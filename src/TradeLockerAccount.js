"use strict";
// TradeLockerAccount.ts: layer 1 of 3. One method per API call.
//
// Reads are retried when the service is briefly unavailable. Trading calls are sent exactly once (see TradeOutcomeUnknownError).
// Every call takes its connection id when it starts. A later `connect` never moves a running call, retry or stream to another account.
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.TradeLockerAccount = exports.grpcPb = void 0;
exports.newRequestId = newRequestId;
const grpc = __importStar(require("@grpc/grpc-js"));
const crypto_1 = require("crypto");
const codec_1 = require("./codec");
const errors_1 = require("./errors");
const sleep_1 = require("./sleep");
/** The generated gRPC clients (package/tradelocker_grpc_pb.js). */
exports.grpcPb = require('../package/tradelocker_grpc_pb');
const GUID = /^([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const CLIENT_REQUEST_ID = /^[A-Za-z0-9_-]{8,100}$/;
/** Reasons after which a stream is opened again although the service gave a reason. */
const RESUBSCRIBE = ['RATE_LIMITED', 'AUTHORITY_BUSY', 'ACCOUNT_RESYNCHRONIZATION_REQUIRED', 'TRADE_HISTORY_OVERFLOW_RESYNCHRONIZE'];
/** "host:port" and whether TLS is used. */
function endpoint(text) {
    const given = text.includes('://') ? text : 'https://' + text;
    let url;
    try {
        url = new URL(given);
    }
    catch {
        throw new TypeError('grpcServer must be "host:port"');
    }
    const secure = url.protocol === 'https:';
    if ((!secure && url.protocol !== 'http:') || url.username || url.password || url.search || url.hash || url.pathname.replace(/\/+$/, '') || !url.hostname) {
        throw new TypeError('grpcServer must be "host:port"');
    }
    if (!secure && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
        throw new TypeError('Without TLS (http://) only localhost, 127.0.0.1 and [::1] are accepted.');
    return { target: `${url.hostname}:${url.port || (secure ? '443' : '80')}`, secure };
}
/**
 * One TradeLocker sign-in on the MetaRPC cloud.
 *
 * Requests and replies are plain objects. Money, prices and quantities are decimal strings, 64-bit integers are strings.
 * An open connection is billed until `disconnect`; `close` and the end of the program do not stop it.
 */
class TradeLockerAccount {
    /** Production gRPC endpoint. */
    static DEFAULT_SERVER = 'tl.mrpc.pro:443';
    /** The gRPC endpoint this account talks to ("host:port"). */
    grpcServer;
    /** The MetaRPC API key in use. */
    apiKey;
    /** Time limit of one ordinary call in milliseconds. */
    callTimeoutMs;
    connection;
    givenId;
    opened = [];
    grant = '';
    providerAccounts = [];
    secure;
    streamSilenceMs;
    channel;
    clients = {};
    openStreams = new Set();
    closed = false;
    closing = new AbortController();
    /** Creates the client. No network call is made. */
    constructor(options = {}) {
        const key = options.apiKey?.trim() || process.env.MRPC_API_KEY?.trim();
        this.apiKey = key || 'TRIAL';
        const { target, secure } = endpoint(options.grpcServer?.trim() || TradeLockerAccount.DEFAULT_SERVER);
        this.grpcServer = target;
        this.secure = secure;
        if (options.id && !GUID.test(options.id))
            throw new TypeError('The connection id must be a GUID.');
        this.givenId = this.connection = options.id ?? '';
        this.callTimeoutMs = options.callTimeoutMs ?? 30000;
        this.streamSilenceMs = options.streamSilenceMs ?? 45000;
        this.channel = new grpc.Channel('dns:' + target, secure ? grpc.credentials.createSsl() : grpc.credentials.createInsecure(), {
            // After a long outage grpc-js would wait up to two minutes before it tries again. Every call fails during that wait.
            'grpc.initial_reconnect_backoff_ms': 500,
            'grpc.max_reconnect_backoff_ms': 5000,
            // A network link can die without a word. The ping finds that out.
            'grpc.keepalive_time_ms': 20000,
            'grpc.keepalive_timeout_ms': 10000,
            'grpc.keepalive_permit_without_calls': 1,
            ...options.channelOptions,
            // grpc-js must never send a call a second time on its own: not by a retry policy of a service config and not by its "transparent" retry.
            // This SDK retries reads itself. A trading call is sent exactly once.
            'grpc.enable_retries': 0,
            'grpc.service_config_disable_resolution': 1,
        });
        for (const name of ['Authentication', 'Connection', 'AccountHelper', 'MarketInfo', 'TradingHelper', 'QuoteHistory', 'SubscriptionService', 'Capabilities']) {
            this.clients[name] = new exports.grpcPb[`${name}Client`](target, null, { channelOverride: this.channel });
        }
    }
    /** The current connection id. Set by `connect`; pass a GUID to the constructor to keep the same id on every run. */
    get id() { return this.connection; }
    /** Every connection this object opened and did not disconnect, oldest first. Each one is billed until `disconnect(connectionId)`. */
    get connectionIds() { return [...this.opened]; }
    /** True without an own API key: about 15 minutes, 3 connections per sign-in, and the service chooses the connection ids. */
    get isTrial() { return this.apiKey === 'TRIAL'; }
    /** The grant of the last sign-in. Keep it to connect again without a new sign-in: `connect(accountId, grantId)`. */
    get grantId() { return this.grant; }
    /** The broker accounts the last sign-in returned. */
    get accounts() { return this.providerAccounts; }
    // ---------------------------------------------------------------- sign-in
    /** Signs in with the TradeLocker e-mail, password and broker server. The password is sent once and not kept by this class. */
    authenticateWithPassword(email, password, server, options) {
        return this.authenticate({ email, password, server }, options);
    }
    /** The raw sign-in call. Fills `grantId` and `accounts`. Not retried. */
    async authenticate(request, options) {
        const reply = await this.once('Authentication', 'authenticate', (0, codec_1.encode)('AuthenticationRequest', request), 'AuthenticationReply', '', options);
        this.grant = reply.grantId;
        this.providerAccounts = [...reply.accounts];
        return reply;
    }
    /**
     * Opens one account of the grant. Fills `id`. Not retried, and it does not close an earlier connection (see `connectionIds`).
     * When the answer is lost, the error's `connectionId` is the id that was tried. Give it as `connectionId` option to repeat the call safely,
     * or pass it to `disconnect`.
     */
    async connect(accountId, grantId, options = {}) {
        const message = (0, codec_1.encode)('ConnectRequest', { accountId, grantId: grantId ?? this.grant });
        const tried = options.connectionId || this.givenId || (0, crypto_1.randomUUID)();
        if (!GUID.test(tried))
            throw new TypeError('The connection id must be a GUID.');
        let data;
        try {
            data = present((await this.once('Connection', 'connect', message, 'ConnectionReply', tried, options)).data);
        }
        catch (e) {
            if (e instanceof errors_1.ApiException)
                e.connectionId ??= tried;
            throw e;
        }
        if (grantId !== undefined)
            this.grant = grantId;
        this.remember(data.id);
        this.connection = data.id;
        return data;
    }
    /** Checks the connection named by `id` without opening a new one. */
    async connectByToken(options) {
        const data = present((await this.read('Connection', 'connectByToken', (0, codec_1.encode)('Empty', {}), 'ConnectionReply', options)).data);
        this.remember(data.id);
        return data;
    }
    /** Repairs the broker link of the connection. Nothing is sent to the market. Not retried. */
    async reconnect(force = false, options = {}) {
        const message = (0, codec_1.encode)('ReconnectRequest', force ? { forceReconnection: true } : {});
        return present((await this.once('Connection', 'reconnect', message, 'ReconnectReply', this.using(options), options)).data);
    }
    /** Closes a connection (default: the current one) and ends its billing. Open positions and orders stay at the broker. Not retried. */
    async disconnect(connectionId, options = {}) {
        if (connectionId !== undefined && typeof connectionId !== 'string')
            throw new TypeError('disconnect takes a connection id');
        const target = connectionId ?? this.using(options);
        const forget = () => { const at = this.opened.indexOf(target); if (at >= 0)
            this.opened.splice(at, 1); };
        try {
            await this.once('Connection', 'disconnect', (0, codec_1.encode)('Empty', {}), 'Empty', target, options);
        }
        catch (e) {
            if (e instanceof errors_1.ApiException && e.code === 'TERMINAL_INSTANCE_NOT_FOUND')
                forget(); // it is already closed
            throw e;
        }
        forget();
    }
    remember(id) {
        if (id && !this.opened.includes(id))
            this.opened.push(id);
    }
    // ---------------------------------------------------------------- reads
    /** What this deployment supports. Needs no connection. */
    getCapabilities(options) {
        return this.read('Capabilities', 'getCapabilities', (0, codec_1.encode)('Empty', {}), 'CapabilitiesReply', options);
    }
    /** Balance, equity, margin and profit. A missing value means "not available", never zero. */
    accountSummary(options) {
        return this.read('AccountHelper', 'accountSummary', (0, codec_1.encode)('Empty', {}), 'AccountSummaryReply', options);
    }
    /** Open positions and pending orders. */
    openedOrders(options) {
        return this.read('AccountHelper', 'openedOrders', (0, codec_1.encode)('Empty', {}), 'Snapshot', options);
    }
    /**
     * Deals in a time range of at most 31 days. The service requires a limit of 1 to 1000; `hasMore` says that there are more.
     * TradeLocker usually returns only the current broker session: check `coverage` (CURRENT_PROVIDER_SESSION or REQUESTED_INTERVAL).
     */
    async history(request, options) {
        return this.read('AccountHelper', 'history', (0, codec_1.encode)('HistoryRequest', request), 'HistoryReply', options);
    }
    /** Recent events and commands of this connection. */
    journal(options) {
        return this.read('AccountHelper', 'journal', (0, codec_1.encode)('Empty', {}), 'JournalReply', options);
    }
    /** All instruments. */
    symbols(options) {
        return this.read('MarketInfo', 'symbols', (0, codec_1.encode)('Empty', {}), 'InstrumentsReply', options);
    }
    /** One instrument. */
    async symbolInfo(symbolId, options) {
        return this.read('MarketInfo', 'symbolInfo', (0, codec_1.encode)('SymbolRequest', { symbolId }), 'Instrument', options);
    }
    /** Current bid and ask. */
    async quote(symbolId, options) {
        return this.read('MarketInfo', 'quote', (0, codec_1.encode)('SymbolRequest', { symbolId }), 'Quote', options);
    }
    /** TradeLocker cannot tell the margin: this answers REQUIRED_MARGIN_UNSUPPORTED. */
    async requiredMargin(request, options) {
        return this.read('MarketInfo', 'requiredMargin', (0, codec_1.encode)('RequiredMarginRequest', request), 'RequiredMarginReply', options);
    }
    /** Price bars. Periods: M1 M5 M15 M30 H1 H4 D1 W1 MN1. A range of at most 31 days and a limit of 1 to 1000. */
    async bars(request, options) {
        return this.read('QuoteHistory', 'bars', (0, codec_1.encode)('BarsRequest', request), 'BarsReply', options);
    }
    /** The stored state of a trading command. A command belongs to its connection: pass `connectionId` after a new `connect`. */
    async getCommand(operation, clientRequestId, options = {}) {
        const connectionId = this.using(options);
        const command = await this.read('TradingHelper', 'getCommand', (0, codec_1.encode)('GetCommandRequest', { operation, clientRequestId }), 'Command', { ...options, connectionId });
        return { ...command, connectionId };
    }
    // ---------------------------------------------------------------- trading: sent exactly once, never replayed
    /** Places an order. Quantities are UNITS, not lots. */
    async orderSend(request, options) {
        return this.trade('OrderSend', 'PlaceOrderRequest', request, options);
    }
    /** Cancels a pending order. */
    async orderCancel(request, options) {
        return this.trade('OrderCancel', 'CancelOrderRequest', request, options);
    }
    /** Changes a pending order. */
    async orderModify(request, options) {
        return this.trade('OrderModify', 'ModifyOrderRequest', request, options);
    }
    /** Closes a position or a part of it. The quantity is required; `close` of the Sugar layer looks it up for you. */
    async positionClose(request, options) {
        return this.trade('PositionClose', 'ClosePositionRequest', request, options);
    }
    /** Changes the stop loss or take profit of a position. */
    async positionModify(request, options) {
        return this.trade('PositionModify', 'ModifyPositionRequest', request, options);
    }
    // ---------------------------------------------------------------- streams
    /** Live quotes of 1 to 20 symbols. Subscribes again when the service ends the stream; event sequence numbers then start again. */
    onQuotes(symbolIds, options = {}) {
        if (!Array.isArray(symbolIds) || symbolIds.length < 1 || symbolIds.length > 20)
            throw new TypeError('Subscribe to 1 to 20 symbols.');
        return this.stream('OnQuotes', (0, codec_1.encode)('SubscribeRequest', { symbolIds }), options, options.connectionId ?? this.connection);
    }
    /**
     * Positions and orders. Every event is the full list. It comes on every change and is repeated while nothing changes (about 10 times a second
     * on TradeLocker, about once a second on cTrader). Compare it with the previous list to find changes.
     */
    onTrade(options = {}) {
        return this.stream('OnTrade', (0, codec_1.encode)('Empty', {}), options, options.connectionId ?? this.connection);
    }
    /** Account figures, at least once a second. */
    onAccount(options = {}) {
        return this.stream('OnAccount', (0, codec_1.encode)('Empty', {}), options, options.connectionId ?? this.connection);
    }
    /** Closes the network channel and ends running streams quietly. It does not disconnect the account and does not stop billing; call `disconnect` for that. */
    close() {
        if (this.closed)
            return;
        this.closed = true;
        this.closing.abort();
        for (const call of this.openStreams)
            call.cancel();
        this.channel.close();
    }
    // ---------------------------------------------------------------- plumbing
    using(options) { return options?.connectionId ?? this.connection; }
    metadata(id) {
        const metadata = new grpc.Metadata();
        metadata.set('apikey', this.apiKey);
        if (id)
            metadata.set('id', id);
        return metadata;
    }
    /** Throws when nothing may be sent any more. */
    ready(signal) {
        if (this.closed)
            throw new errors_1.ApiException('CLIENT_CLOSED', 'CLIENT_CLOSED: close() was called on this account.', grpc.status.FAILED_PRECONDITION, undefined, true);
        if (signal?.aborted)
            throw (0, sleep_1.cancelled)();
    }
    /** Sends one unary call exactly once. */
    async once(service, method, request, reply, id, options = {}) {
        this.ready(options.signal);
        const message = await new Promise((resolve, reject) => {
            const deadline = Date.now() + (options.timeoutMs ?? this.callTimeoutMs);
            const call = this.clients[service][method](request, this.metadata(id), { deadline }, (error, value) => {
                options.signal?.removeEventListener('abort', abort);
                if (error)
                    reject(errors_1.ApiException.from(error));
                else
                    resolve(value);
            });
            const abort = () => call.cancel();
            options.signal?.addEventListener('abort', abort, { once: true });
        });
        return (0, codec_1.decode)(reply, message);
    }
    /** Up to three tries on UNAVAILABLE, all on the same connection. Only for calls that change nothing. */
    async read(service, method, request, reply, options = {}) {
        const id = this.using(options);
        for (let attempt = 1;; attempt++) {
            try {
                return await this.once(service, method, request, reply, id, options);
            }
            catch (e) {
                if (!(e instanceof errors_1.ApiException) || e.statusCode !== grpc.status.UNAVAILABLE || attempt >= 3)
                    throw e;
                await (0, sleep_1.sleep)(250 * attempt, options.signal);
            }
        }
    }
    /** A trading call: one send, and an error that says so when the answer is lost. */
    trade(operation, type, request, options = {}) {
        const connectionId = this.using(options);
        const given = request?.clientRequestId;
        const clientRequestId = given === undefined || given === null || given === '' ? newRequestId() : given;
        if (typeof clientRequestId !== 'string' || !CLIENT_REQUEST_ID.test(clientRequestId))
            throw new TypeError('clientRequestId must be 8 to 100 characters of A-Z a-z 0-9 _ -');
        return (0, errors_1.tagged)(clientRequestId, connectionId, async () => {
            const order = type === 'PlaceOrderRequest' ? request : undefined;
            if (order?.type === 'market' && order.price !== undefined && order.price !== null)
                throw new TypeError('a market order has no price');
            const orderType = order?.type;
            const message = (0, codec_1.encode)(type, { ...request, clientRequestId });
            this.ready(options.signal);
            try {
                const command = await this.once('TradingHelper', operation[0].toLowerCase() + operation.slice(1), message, 'Command', connectionId, options);
                if (!command.operation && command.state === 'COMMAND_STATE_UNSPECIFIED')
                    throw new errors_1.ApiException('UNKNOWN', 'The answer was empty.', grpc.status.UNKNOWN);
                return { ...command, connectionId, ...(orderType ? { orderType } : {}) };
            }
            catch (e) {
                if (e instanceof errors_1.ApiException && e.isRefusal)
                    throw e;
                throw new errors_1.TradeOutcomeUnknownError(operation, clientRequestId, connectionId, errors_1.ApiException.from(e), orderType);
            }
        });
    }
    async *stream(name, request, options, id) {
        const { signal, onReconnect } = options;
        const method = name[0].toLowerCase() + name.slice(1);
        const over = () => this.closed || signal?.aborted === true;
        let waitMs = 500;
        let attempt = 0;
        while (!over()) {
            const call = this.clients.SubscriptionService[method](request, this.metadata(id));
            const abort = () => call.cancel();
            call.on('error', () => { });
            signal?.addEventListener('abort', abort, { once: true });
            this.openStreams.add(call);
            const events = call[Symbol.asyncIterator]();
            let silent = false;
            let cause;
            try {
                for (;;) {
                    // The watchdog counts only the time spent waiting for the service, not the time the caller needs for an event.
                    const watchdog = setTimeout(() => { silent = true; call.cancel(); }, this.streamSilenceMs);
                    let next;
                    try {
                        next = await events.next();
                    }
                    finally {
                        clearTimeout(watchdog);
                    }
                    if (over())
                        return;
                    if (next.done)
                        break;
                    waitMs = 500;
                    attempt = 0;
                    yield (0, codec_1.decode)('StreamEvent', next.value);
                    if (over())
                        return;
                }
                // The service ends streams normally when it is updated; the client is expected to subscribe again.
                cause = new errors_1.ApiException('STREAM_ENDED', 'STREAM_ENDED: the service ended the stream; subscribing again.', grpc.status.OK);
            }
            catch (e) {
                if (over())
                    return;
                if (!silent && (!(e instanceof Error) || typeof e.code !== 'number'))
                    throw e;
                cause = silent ? new errors_1.ApiException('STREAM_SILENT', `STREAM_SILENT: no event for ${this.streamSilenceMs} ms; subscribing again.`, grpc.status.DEADLINE_EXCEEDED, e)
                    : errors_1.ApiException.from(e);
                if (!silent && !resubscribes(cause)) {
                    cause.connectionId = id;
                    throw cause;
                }
            }
            finally {
                this.openStreams.delete(call);
                signal?.removeEventListener('abort', abort);
                call.cancel();
            }
            attempt++;
            notify(onReconnect, { stream: name, attempt, waitMs, cause });
            const stop = new AbortController();
            const end = () => stop.abort();
            signal?.addEventListener('abort', end, { once: true });
            this.closing.signal.addEventListener('abort', end, { once: true });
            if (over())
                end();
            try {
                await (0, sleep_1.sleep)(waitMs, stop.signal);
            }
            catch {
                return;
            }
            finally {
                signal?.removeEventListener('abort', end);
                this.closing.signal.removeEventListener('abort', end);
            }
            waitMs = Math.min(waitMs * 2, 10_000);
        }
    }
}
exports.TradeLockerAccount = TradeLockerAccount;
/** A new request id: 32 hexadecimal characters. */
function newRequestId() { return (0, crypto_1.randomUUID)().replace(/-/g, ''); }
function resubscribes(e) {
    if (e.statusCode === grpc.status.UNAVAILABLE || e.statusCode === grpc.status.RESOURCE_EXHAUSTED || RESUBSCRIBE.includes(e.code))
        return true;
    return !e.hasReason && (e.statusCode === grpc.status.INTERNAL || e.statusCode === grpc.status.UNKNOWN || e.statusCode === grpc.status.CANCELLED);
}
/** The caller's callback can never stop a stream. */
function notify(callback, event) {
    try {
        Promise.resolve(callback?.(event)).catch(() => { });
    }
    catch { /* ignored */ }
}
function present(data) {
    if (data === undefined)
        throw new errors_1.ApiException('EMPTY_REPLY', 'EMPTY_REPLY: the service answered without data.', grpc.status.INTERNAL);
    return data;
}
