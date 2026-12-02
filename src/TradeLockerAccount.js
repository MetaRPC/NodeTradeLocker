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
exports.isHeader = exports.TradeLockerAccount = exports.LEASE = exports.grpcPb = void 0;
exports.normalId = normalId;
exports.newRequestId = newRequestId;
const grpc = __importStar(require("@grpc/grpc-js"));
const crypto_1 = require("crypto");
const codec_1 = require("./codec");
const errors_1 = require("./errors");
const sleep_1 = require("./sleep");
const stream_1 = require("./stream");
/** The generated gRPC clients (package/tradelocker_grpc_pb.js). */
exports.grpcPb = require('../package/tradelocker_grpc_pb');
const GUID = /^([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const CLIENT_REQUEST_ID = /^[A-Za-z0-9_-]{8,100}$/;
/** @internal The connection an operation belongs to. It is captured when the operation starts. */
exports.LEASE = Symbol('lease');
/** How long "not found" is not believed for an id whose Connect ended unclear: the service may still be opening it. */
const UNCLEAR_MS = 5000;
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
    get apiKey() { return this.#apiKey; }
    /** Time limit of one ordinary call in milliseconds. */
    get callTimeoutMs() { return this.#callTimeoutMs; }
    set callTimeoutMs(value) { this.#callTimeoutMs = (0, sleep_1.duration)(value, 'callTimeoutMs'); }
    // Private fields (#) are never printed.
    #apiKey;
    #callTimeoutMs;
    #connection;
    #givenId;
    /** The id of the constructor was used: it may be open, also when it was opened by an earlier run. */
    #givenUsed = false;
    #opened = [];
    /** Connect calls that are running now: the id that is being tried. */
    #connecting = new Map();
    /** The id of an unclear Connect, per account: the next Connect to that account uses it again. */
    #unclear = new Map();
    #states = new Map();
    /** Where trades were sent: operation and request id -> connection ids. */
    #sentOn = new Map();
    #grant = '';
    #providerAccounts = [];
    #secure;
    #streamSilenceMs;
    #channel;
    #clients = {};
    #streams = new Map();
    #closed = false;
    /** Creates the client. No network call is made. */
    constructor(options = {}) {
        const key = options.apiKey?.trim() || process.env.MRPC_API_KEY?.trim();
        this.#apiKey = key || 'TRIAL';
        if (!(0, exports.isHeader)(this.#apiKey))
            throw new TypeError('The API key has characters that cannot be sent.');
        const { target, secure } = endpoint(options.grpcServer?.trim() || TradeLockerAccount.DEFAULT_SERVER);
        this.grpcServer = target;
        this.#secure = secure;
        if (options.id && !GUID.test(options.id))
            throw new TypeError('The connection id must be a GUID.');
        this.#givenId = this.#connection = normalId(options.id ?? '');
        this.#callTimeoutMs = (0, sleep_1.duration)(options.callTimeoutMs ?? 30000, 'callTimeoutMs');
        this.#streamSilenceMs = (0, sleep_1.duration)(options.streamSilenceMs ?? 45000, 'streamSilenceMs');
        this.#channel = new grpc.Channel('dns:' + target, secure ? grpc.credentials.createSsl() : grpc.credentials.createInsecure(), {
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
            this.#clients[name] = new exports.grpcPb[`${name}Client`](target, null, { channelOverride: this.#channel });
        }
    }
    /** The current connection id. Set by `connect`; pass a GUID to the constructor to keep the same id on every run. */
    get id() { return this.#connection; }
    /**
     * Every connection this object opened, or may have opened when the answer to `connect` was lost, and did not disconnect, oldest first. Also the id
     * of the constructor as soon as any call was sent with it: it may be open from an earlier run.
     * Each one is billed until it is disconnected: see `disconnectAll`.
     */
    get connectionIds() {
        return this.#givenUsed && !this.#opened.includes(this.#givenId) ? [...this.#opened, this.#givenId] : [...this.#opened];
    }
    /** True without an own API key: about 15 minutes, 3 connections per sign-in, and the service chooses the connection ids. */
    get isTrial() { return this.#apiKey === 'TRIAL'; }
    /** The grant of the last sign-in. Keep it to connect again without a new sign-in: `connect(accountId, grantId)`. */
    get grantId() { return this.#grant; }
    /** The broker accounts the last sign-in returned. */
    get accounts() { return this.#providerAccounts; }
    /** @internal */
    get grpcChannel() { return this.#channel; }
    /** What printing and JSON show: never the key, the grant or a connection id in full. */
    toJSON() {
        return { grpcServer: this.grpcServer, trial: this.isTrial, connection: this.#connection ? (0, errors_1.masked)(this.#connection) : 'none', openConnections: this.#opened.length, accounts: this.#providerAccounts.length };
    }
    [Symbol.for('nodejs.util.inspect.custom')]() { return `TradeLockerAccount ${JSON.stringify(this)}`; }
    // ---------------------------------------------------------------- sign-in
    /** Signs in with the TradeLocker e-mail, password and broker server. The password is sent once and not kept by this class. */
    authenticateWithPassword(email, password, server, options) {
        return this.authenticate({ email, password, server }, options);
    }
    /** The raw sign-in call. Fills `grantId` and `accounts`. Not retried. */
    async authenticate(request, options) {
        const reply = await this.once('Authentication', 'authenticate', (0, codec_1.encode)('AuthenticationRequest', request), 'AuthenticationReply', undefined, options);
        this.#grant = reply.grantId;
        this.#providerAccounts = [...reply.accounts];
        return (0, errors_1.hide)(reply, 'grantId', reply.grantId);
    }
    /**
     * Opens one account of the grant. Fills `id`. Not retried, and it does not close an earlier connection (see `connectionIds`).
     * When the answer is lost the connection may be open and billed: its id stays in `connectionIds`, and the next `connect` to the same account
     * uses the same id again, which is safe. The error's `connectionId` is the id that was tried. A signal only stops the waiting: the call goes on,
     * and `disconnectAll` waits for it and closes what it opened.
     */
    async connect(accountId, grantId, options = {}) {
        const message = (0, codec_1.encode)('ConnectRequest', { accountId, grantId: grantId ?? this.#grant });
        const tried = normalId(options.connectionId ?? '') || this.#givenId || this.#unclear.get(accountId) || (0, crypto_1.randomUUID)();
        if (!GUID.test(tried))
            throw new TypeError('The connection id must be a GUID.');
        this.ready(undefined, options.signal);
        // A Connect that was sent is never cancelled: the service could finish it after we had "closed" the id, and it would stay open and billed.
        const call = this.openConnection(accountId, message, tried, options);
        this.#connecting.set(call, { tried, accountId });
        call.then(() => this.#connecting.delete(call), () => this.#connecting.delete(call));
        const data = await this.unlessAborted(call, options.signal, tried);
        if (grantId !== undefined)
            this.#grant = grantId;
        this.#connection = data.id;
        return data;
    }
    /** The Connect call itself. It does its bookkeeping also when nobody waits for it any more. */
    async openConnection(accountId, message, tried, options) {
        let data;
        try {
            data = present((await this.once('Connection', 'connect', message, 'ConnectionReply', { id: tried, version: -1 }, { timeoutMs: options.timeoutMs })).data);
        }
        catch (e) {
            if (e instanceof errors_1.ApiException) {
                e.connectionId ??= tried;
                // A refusal changes nothing: an id that was open before stays open. After anything else the connection may exist.
                if (!e.isRefusal && !e.nothingSent) {
                    this.remember(tried);
                    this.#unclear.set(accountId, tried);
                    const state = this.state(tried);
                    state.unclearUntil = Date.now() + UNCLEAR_MS;
                    // The id may belong to the new account now: what was started before must not reach it.
                    if (state.ended || (state.accountId !== undefined && state.accountId !== accountId)) {
                        state.lease++;
                        state.symbols++;
                        state.accountId = state.createdMs = undefined;
                        state.ended = true;
                        this.recheckStreams(tried);
                    }
                }
            }
            throw e;
        }
        if (this.#unclear.get(accountId) === tried)
            this.#unclear.delete(accountId);
        this.state(data.id).unclearUntil = undefined;
        this.remember(data.id);
        this.renew(data);
        return (0, errors_1.hide)(data, 'id', data.id);
    }
    /** Stops waiting when the caller aborts; the call goes on. */
    unlessAborted(call, signal, connectionId) {
        if (!signal)
            return call;
        return new Promise((resolve, reject) => {
            const stop = () => {
                const e = (0, sleep_1.cancelled)();
                e.nothingSent = false;
                e.connectionId = connectionId;
                reject(e);
            };
            signal.addEventListener('abort', stop, { once: true });
            const done = () => signal.removeEventListener('abort', stop);
            call.then((v) => { done(); resolve(v); }, (e) => { done(); reject(e); });
        });
    }
    /** Checks the connection named by `id` without opening a new one. */
    async connectByToken(options) {
        const data = present((await this.read('Connection', 'connectByToken', (0, codec_1.encode)('Empty', {}), 'ConnectionReply', options)).data);
        this.remember(data.id);
        this.renew(data);
        return (0, errors_1.hide)(data, 'id', data.id);
    }
    /** Repairs the broker link of the connection. Nothing is sent to the market. Not retried. */
    async reconnect(force = false, options = {}) {
        const message = (0, codec_1.encode)('ReconnectRequest', force ? { forceReconnection: true } : {});
        const lease = this.lease(options);
        const data = present((await this.once('Connection', 'reconnect', message, 'ReconnectReply', lease, options)).data);
        if (GUID.test(lease.id))
            this.remember(lease.id);
        return (0, errors_1.hide)(data, 'id', data.id);
    }
    /**
     * Closes a connection (default: the current one) and ends its billing. Open positions and orders stay at the broker. Not retried.
     * It takes at most 10 seconds and cannot be cancelled, so that it also works while your program is being stopped.
     */
    async disconnect(connectionId, options = {}) {
        if (connectionId !== undefined && connectionId !== '' && !(0, exports.isHeader)(connectionId))
            throw new TypeError('disconnect takes a connection id');
        const id = normalId(connectionId || this.#connection);
        const timeoutMs = (0, sleep_1.duration)(options.timeoutMs ?? Math.min(10_000, this.#callTimeoutMs), 'timeoutMs');
        const until = Date.now() + timeoutMs;
        for (;;) {
            try {
                await this.once('Connection', 'disconnect', (0, codec_1.encode)('Empty', {}), 'Empty', { id, version: -1 }, { timeoutMs: Math.max(until - Date.now(), 100) });
                this.forget(id);
                return;
            }
            catch (e) {
                if (e instanceof errors_1.ApiException)
                    e.connectionId ??= id;
                if (e instanceof errors_1.ApiException && e.code === 'TERMINAL_INSTANCE_NOT_FOUND') {
                    const unclearUntil = this.state(id).unclearUntil ?? 0;
                    if (Date.now() < Math.min(unclearUntil, until)) {
                        await (0, sleep_1.sleep)(250);
                        continue;
                    } // the service may still be opening it
                    if (Date.now() >= unclearUntil)
                        this.forget(id); // it is already closed
                }
                throw e;
            }
        }
    }
    /**
     * Closes every connection of `connectionIds`, all at the same time, and ends their billing. A connection that is already
     * closed counts as done. It does not throw: it returns the ids that could not be closed. Those may still be open and billed.
     */
    async disconnectAll(options = {}) {
        const timeoutMs = (0, sleep_1.duration)(options.timeoutMs ?? Math.min(10_000, this.#callTimeoutMs), 'timeoutMs');
        if (this.#connecting.size) {
            const limit = new AbortController(); // a Connect that is just running may open one more connection
            await Promise.race([Promise.allSettled([...this.#connecting.keys()]), (0, sleep_1.sleep)(timeoutMs, limit.signal).catch(() => { })]);
            limit.abort();
            for (const { tried: id } of this.#connecting.values()) { // still running: it may open at any moment
                this.remember(id);
                this.state(id).unclearUntil = Date.now() + UNCLEAR_MS;
            }
        }
        const ids = this.connectionIds;
        const results = await Promise.all(ids.map(async (id) => {
            try {
                await this.disconnect(id, { timeoutMs });
                return undefined;
            }
            catch (e) {
                return e instanceof errors_1.ApiException && e.code === 'TERMINAL_INSTANCE_NOT_FOUND' && !this.connectionIds.includes(id) ? undefined : id;
            }
        }));
        return results.filter((id) => id !== undefined);
    }
    remember(id) {
        if (id && !this.#opened.some((x) => same(x, id)))
            this.#opened.push(id);
    }
    forget(id) {
        const at = this.#opened.findIndex((x) => same(x, id));
        if (at >= 0)
            this.#opened.splice(at, 1);
        if (same(id, this.#givenId))
            this.#givenUsed = false;
        for (const [account, unclear] of this.#unclear)
            if (same(unclear, id))
                this.#unclear.delete(account);
        const state = this.state(id);
        state.lease++;
        state.symbols++;
        state.accountId = state.createdMs = state.unclearUntil = undefined;
        state.ended = true;
        this.recheckStreams(id);
    }
    /** After a Connect: symbol lists start again; what was started on another account under this id must not go on. */
    renew(data) {
        const state = this.state(data.id);
        state.symbols++;
        if (state.ended || (state.accountId !== undefined && (state.accountId !== data.accountId || state.createdMs !== data.createdMs)))
            state.lease++;
        state.ended = false;
        state.accountId = data.accountId;
        state.createdMs = data.createdMs;
        this.recheckStreams(data.id);
    }
    recheckStreams(id) {
        for (const [stream, connectionId] of this.#streams)
            if (same(connectionId, id))
                stream.recheck();
    }
    state(id) {
        const key = normalId(id);
        let state = this.#states.get(key);
        if (!state)
            this.#states.set(key, state = { lease: 0, symbols: 0 });
        return state;
    }
    /** @internal The connection of this moment, or the one the options name. */
    lease(options) {
        if (options?.[exports.LEASE])
            return options[exports.LEASE];
        if (options?.connectionId !== undefined && !(0, exports.isHeader)(options.connectionId))
            throw new TypeError('connectionId must be printable text and not empty');
        const id = normalId(options?.connectionId ?? this.#connection);
        return { id, version: this.state(id).lease };
    }
    /** @internal The options with the connection of this moment, for a helper of several steps. */
    pin(options) {
        const lease = this.lease(options);
        return { ...options, connectionId: lease.id, [exports.LEASE]: lease };
    }
    /** @internal Changes with every Connect and Disconnect of the connection: a symbol list is valid for one value only. */
    symbolsVersion(lease) { return this.state(lease.id).symbols; }
    /** @internal The connections a trade with this request id was sent on. */
    sentOn(operation, clientRequestId) { return [...this.#sentOn.get(operation + ' ' + clientRequestId) ?? []]; }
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
        const lease = this.lease(options);
        const connectionId = lease.id;
        const command = await this.read('TradingHelper', 'getCommand', (0, codec_1.encode)('GetCommandRequest', { operation, clientRequestId }), 'Command', { ...options, [exports.LEASE]: lease });
        return (0, errors_1.hide)(command, 'connectionId', connectionId);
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
    /**
     * Live quotes of 1 to 20 symbols. Subscribes again when the service ends the stream; event sequence numbers then start again.
     * When your loop is slow you get the newest quote of every symbol, not old ones.
     */
    onQuotes(symbolIds, options = {}) {
        if (!Array.isArray(symbolIds) || symbolIds.length < 1 || symbolIds.length > 20)
            throw new TypeError('Subscribe to 1 to 20 symbols.');
        return this.stream('OnQuotes', (0, codec_1.encode)('SubscribeRequest', { symbolIds }), options);
    }
    /**
     * Positions and orders. Every event is the full list. It comes on every change and is repeated while nothing changes (about 10 times a second
     * on TradeLocker, about once a second on cTrader). Compare it with the previous list to find changes. When your loop is slow you get the newest list.
     */
    onTrade(options = {}) {
        return this.stream('OnTrade', (0, codec_1.encode)('Empty', {}), options);
    }
    /** Account figures, at least once a second. When your loop is slow you get the newest figures. */
    onAccount(options = {}) {
        return this.stream('OnAccount', (0, codec_1.encode)('Empty', {}), options);
    }
    /** Closes the network channel and ends running streams quietly. It does not disconnect the account and does not stop billing; call `disconnect` for that. */
    close() {
        if (this.#closed)
            return;
        this.#closed = true;
        for (const stream of [...this.#streams.keys()])
            stream.stop();
        this.#channel.close();
    }
    // ---------------------------------------------------------------- plumbing
    metadata(id) {
        const metadata = new grpc.Metadata();
        metadata.set('apikey', this.#apiKey);
        if (id)
            metadata.set('id', id);
        return metadata;
    }
    /** Throws when nothing may be sent any more. */
    ready(lease, signal) {
        if (this.#closed)
            throw errors_1.ApiException.notSent('CLIENT_CLOSED', 'close() was called on this account.');
        if (signal?.aborted)
            throw (0, sleep_1.cancelled)();
        if (lease && lease.version >= 0 && this.state(lease.id).lease !== lease.version) {
            const e = errors_1.ApiException.notSent('CONNECTION_CHANGED', 'the connection was closed or now belongs to another account. Nothing was sent.');
            e.connectionId = lease.id;
            throw e;
        }
    }
    /**
     * While a Connect to another account is running on this id, nobody knows whose id it is. Wait for its end: after a refusal the call goes on, else
     * `ready` refuses it.
     */
    async settled(lease, signal) {
        if (!lease || lease.version < 0)
            return;
        for (;;) {
            const running = [...this.#connecting].find(([, c]) => same(c.tried, lease.id) && this.state(lease.id).accountId !== c.accountId);
            if (!running)
                return;
            const limit = new AbortController();
            const stop = () => limit.abort();
            signal?.addEventListener('abort', stop, { once: true });
            await Promise.race([running[0].then(() => undefined, () => undefined), (0, sleep_1.sleep)(2147483647, limit.signal).catch(() => undefined)]);
            signal?.removeEventListener('abort', stop);
            limit.abort();
            if (signal?.aborted)
                throw (0, sleep_1.cancelled)();
            await undefined; // lets the bookkeeping of the Connect run
        }
    }
    /** Sends one unary call exactly once. */
    async once(service, method, request, reply, lease, options = {}) {
        const timeoutMs = options.timeoutMs === undefined ? this.#callTimeoutMs : (0, sleep_1.duration)(options.timeoutMs, 'timeoutMs');
        if (this.#connecting.size)
            await this.settled(lease, options.signal);
        this.ready(lease, options.signal);
        if (service !== 'Connection' || (method !== 'connect' && method !== 'disconnect'))
            this.noteUsed(lease);
        const message = await new Promise((resolve, reject) => {
            const deadline = Date.now() + timeoutMs;
            const call = this.#clients[service][method](request, this.metadata(lease?.id ?? ''), { deadline }, (error, value) => {
                options.signal?.removeEventListener('abort', abort);
                if (error)
                    reject(this.noteGone(lease, errors_1.ApiException.from(error)));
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
        const lease = this.lease(options);
        for (let attempt = 1;; attempt++) {
            try {
                return await this.once(service, method, request, reply, lease, options);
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
        const lease = this.lease(options);
        const connectionId = lease.id;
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
            if (options.timeoutMs !== undefined)
                (0, sleep_1.duration)(options.timeoutMs, 'timeoutMs');
            if (this.#connecting.size)
                await this.settled(lease, options.signal);
            this.ready(lease, options.signal);
            this.noteSent(operation + ' ' + clientRequestId, connectionId);
            try {
                const command = await this.once('TradingHelper', operation[0].toLowerCase() + operation.slice(1), message, 'Command', lease, options);
                if (!command.operation && command.state === 'COMMAND_STATE_UNSPECIFIED')
                    throw new errors_1.ApiException('UNKNOWN', 'The answer was empty.', grpc.status.UNKNOWN);
                return (0, errors_1.hide)({ ...command, ...(orderType ? { orderType } : {}) }, 'connectionId', connectionId);
            }
            catch (e) {
                if (e instanceof errors_1.ApiException && (e.isRefusal || e.nothingSent))
                    throw e;
                throw new errors_1.TradeOutcomeUnknownError(operation, clientRequestId, connectionId, errors_1.ApiException.from(e), orderType);
            }
        });
    }
    noteUsed(lease) {
        if (lease?.id && lease.id === this.#givenId)
            this.#givenUsed = true;
    }
    /** "Not found" ends the use of the constructor id, but not while an unclear Connect may still be opening it. */
    noteGone(lease, e) {
        if (lease?.id && lease.id === this.#givenId && e.code === 'TERMINAL_INSTANCE_NOT_FOUND' && Date.now() >= (this.state(lease.id).unclearUntil ?? 0))
            this.#givenUsed = false;
        return e;
    }
    noteSent(key, connectionId) {
        let ids = this.#sentOn.get(key);
        if (!ids) {
            if (this.#sentOn.size >= 20_000)
                this.#sentOn.delete(this.#sentOn.keys().next().value);
            this.#sentOn.set(key, ids = new Set());
        }
        ids.add(connectionId);
    }
    stream(name, request, options) {
        const lease = this.lease(options);
        const method = name[0].toLowerCase() + name.slice(1);
        const stream = new stream_1.EventStream({
            name, connectionId: lease.id, silenceMs: this.#streamSilenceMs, signal: options.signal, onReconnect: options.onReconnect,
            open: () => { this.noteUsed(lease); return this.#clients.SubscriptionService[method](request, this.metadata(lease.id)); },
            failed: (e) => { this.noteGone(lease, e); },
            check: () => this.ready(lease),
            settled: () => this.settled(lease),
            ended: (s) => { this.#streams.delete(s); },
        });
        if (this.#closed)
            stream.stop();
        else if (!options.signal?.aborted)
            this.#streams.set(stream, lease.id);
        return stream;
    }
}
exports.TradeLockerAccount = TradeLockerAccount;
/** Text that can be sent as a header. */
const isHeader = (text) => typeof text === 'string' && /^[\x21-\x7e]+$/.test(text);
exports.isHeader = isHeader;
/** @internal The spelling the service uses for a connection id: lower case with dashes. Other text stays as it is. */
function normalId(id) {
    if (!GUID.test(id))
        return id;
    const x = id.replace(/-/g, '').toLowerCase();
    return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
const same = (a, b) => normalId(a) === normalId(b);
/** A new request id: 32 hexadecimal characters. */
function newRequestId() { return (0, crypto_1.randomUUID)().replace(/-/g, ''); }
function present(data) {
    if (data === undefined)
        throw new errors_1.ApiException('EMPTY_REPLY', 'EMPTY_REPLY: the service answered without data.', grpc.status.INTERNAL);
    return data;
}
