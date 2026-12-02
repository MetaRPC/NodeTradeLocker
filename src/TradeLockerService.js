"use strict";
// TradeLockerService.ts: layer 2 of 3. Symbol names and plain values instead of raw requests.
//
// Every helper takes the connection id when it starts and uses it for all of its steps.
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
exports.TradeLockerService = void 0;
const grpc = __importStar(require("@grpc/grpc-js"));
const codec_1 = require("./codec");
const errors_1 = require("./errors");
const TradeLockerAccount_1 = require("./TradeLockerAccount");
const sleep_1 = require("./sleep");
const messages_1 = require("./messages");
const ms = (t) => (t instanceof Date ? String(t.getTime()) : t);
const FINAL = [messages_1.CommandState.COMPLETED, messages_1.CommandState.REJECTED, messages_1.CommandState.EXPIRED_BEFORE_DISPATCH];
class TradeLockerService {
    account;
    #lists = new Map();
    constructor(account) {
        this.account = account;
        if (!account)
            throw new TypeError('account is required');
    }
    /** @internal The options with the connection of this moment. */
    pin(options) { return this.account.pin(options); }
    toJSON() { return { account: this.account }; }
    [Symbol.for('nodejs.util.inspect.custom')]() { return `TradeLockerService ${JSON.stringify(this)}`; }
    /** Account balance, or undefined when not available. */
    async balance(options) { return (await this.account.accountSummary(options)).balance; }
    /** Account equity, or undefined when not available. */
    async equity(options) { return (await this.account.accountSummary(options)).equity; }
    // ---------------------------------------------------------------- symbols
    /**
     * Finds an instrument by name (for example EURUSD) or id. The list is kept per connection. A name in exact case wins, then a name that is
     * unique without regard to case, then an id. Several matches throw SYMBOL_AMBIGUOUS.
     */
    symbol(nameOrId, options) {
        return this.lookup(nameOrId, options, (all) => {
            const exact = all.filter((i) => i.name === nameOrId);
            const lower = String(nameOrId).toLowerCase();
            const named = exact.length ? exact : all.filter((i) => i.name.toLowerCase() === lower);
            const ids = [...new Set(named.map((i) => i.id))];
            if (ids.length > 1)
                throw new errors_1.ApiException('SYMBOL_AMBIGUOUS', `SYMBOL_AMBIGUOUS: ${nameOrId} matches the ids ${ids.join(', ')}; use the exact name or symbolById.`, grpc.status.FAILED_PRECONDITION, undefined, true);
            return named[0] ?? all.find((i) => i.id === nameOrId);
        });
    }
    /** Finds an instrument by its id only. */
    symbolById(id, options) {
        return this.lookup(id, options, (all) => all.find((i) => i.id === id));
    }
    async lookup(what, options, find) {
        const pinned = this.pin(options);
        if (typeof what !== 'string' || what.trim() === '')
            throw new TypeError('the symbol is empty');
        // A list is valid for one Connect only: the same id can later belong to another account with other symbol ids.
        const kept = this.#lists.get(pinned.connectionId);
        let found = kept && kept.version === this.account.symbolsVersion(this.account.lease(pinned)) ? find(kept.all) : undefined;
        if (!found)
            found = find(await this.loadSymbols(pinned)); // a miss reads the list once (more)
        if (!found)
            throw new errors_1.ApiException('SYMBOL_NOT_FOUND', 'SYMBOL_NOT_FOUND: ' + what, grpc.status.NOT_FOUND, undefined, true);
        return found;
    }
    async loadSymbols(options) {
        const version = this.account.symbolsVersion(this.account.lease(options));
        const all = (await this.account.symbols(options)).instruments;
        this.#lists.delete(options.connectionId);
        if (all.length) {
            if (this.#lists.size >= 50)
                this.#lists.delete(this.#lists.keys().next().value);
            this.#lists.set(options.connectionId, { all, version });
        }
        return all;
    }
    // ---------------------------------------------------------------- reads
    /** Bid and ask of a symbol. */
    async quote(symbol, options) {
        const pinned = this.pin(options);
        const q = await this.account.quote((await this.symbol(symbol, pinned)).id, pinned);
        return { bid: q.bid, ask: q.ask };
    }
    /** Open positions, all or of one symbol. */
    async positions(symbol, options) {
        const pinned = this.pin(options);
        const all = (await this.account.openedOrders(pinned)).positions;
        if (symbol === undefined || symbol === null)
            return all;
        const { id } = await this.symbol(symbol, pinned);
        return all.filter((p) => p.symbolId === id);
    }
    /** Deals of a range of at most 31 days, up to `limit` (1 to 1000, default 1000). When `hasMore` is true ask again for a smaller range. */
    async history(from, to, limit = 1000, options) {
        return this.account.history({ fromMs: ms(from), toMs: ms(to), limit }, options);
    }
    /** Bars of a range of at most 31 days, up to `limit` (1 to 1000, default 1000). When `hasMore` is true ask again for a smaller range. */
    async bars(symbol, period, from, to, limit = 1000, options) {
        const pinned = this.pin(options);
        return this.account.bars({ symbolId: (await this.symbol(symbol, pinned)).id, period, fromMs: ms(from), toMs: ms(to), limit }, pinned);
    }
    // ---------------------------------------------------------------- trading
    /** Places an order. `quantity` is in UNITS. Sent exactly once, on the connection of this moment. */
    async order(order, options) {
        const pinned = this.pin(options);
        const clientRequestId = order?.clientRequestId || (0, TradeLockerAccount_1.newRequestId)();
        return (0, errors_1.tagged)(clientRequestId, pinned.connectionId, async () => {
            (0, codec_1.onlyKeys)(order, ['symbol', 'side', 'type', 'quantity', 'price', 'stopLoss', 'takeProfit', 'clientRequestId'], 'order');
            const { symbol, side, type, quantity, price, stopLoss, takeProfit } = order;
            if (side !== 'buy' && side !== 'sell')
                throw new TypeError('side must be buy or sell');
            if (type !== 'market' && type !== 'limit' && type !== 'stop')
                throw new TypeError('type must be market, limit or stop');
            (0, codec_1.positiveText)(quantity, 'quantity');
            if (type === 'market' && price !== undefined && price !== null)
                throw new TypeError('a market order has no price');
            if (type !== 'market' && (price === undefined || price === null))
                throw new TypeError('price is required for limit and stop orders');
            for (const [name, value] of Object.entries({ price, stopLoss, takeProfit }))
                if (value !== undefined && value !== null)
                    (0, codec_1.positiveText)(value, name);
            const symbolId = (await this.symbol(symbol, pinned)).id;
            return this.account.orderSend({ symbolId, side, type, quantity, price, stopLoss, takeProfit, clientRequestId }, pinned);
        });
    }
    /**
     * Waits for the result of a trade. It only reads; it never sends a trade. It asks on the connection the trade was sent on, also through short
     * outages, until the state is COMPLETED, REJECTED or EXPIRED_BEFORE_DISPATCH, or until the time is over. Then it returns the last known
     * command, whose state may still be open: that is neither success nor failure. A resting limit or stop order stays SUBMITTED and is
     * returned as soon as its order id is known. When you stop it (signal, `close()`), it throws TradeOutcomeUnknownError with the last known
     * command in `command`. A request id that was used on several connections needs a `connectionId`: else AMBIGUOUS_REQUEST_ID.
     */
    async waitForResult(command, options = {}) {
        const ref = this.ref(command);
        const known = 'state' in command ? command : undefined;
        if (known && FINAL.includes(known.state)) {
            stopped(ref, options.signal, known);
            return known;
        }
        const { last, error } = await this.poll(ref, options, undefined, known);
        if (last)
            return last;
        if (known)
            return known;
        throw error ?? new errors_1.ApiException('COMMAND_NOT_KNOWN', 'COMMAND_NOT_KNOWN: the service did not answer in time.', grpc.status.DEADLINE_EXCEEDED);
    }
    /**
     * Asks what became of a trade whose answer was lost, or of a command that is not final. It only reads; it never sends the trade again, and it
     * asks on the connection the trade was sent on. Returns undefined when the service has no record of it there. That alone does not prove that
     * nothing happened: check your positions. When the service cannot be reached in time, or when you stop it, it throws the original
     * TradeOutcomeUnknownError again. When the service refuses the question, it throws a TradeOutcomeUnknownError with that reason as its cause.
     */
    async resolveOutcome(lost, options = {}) {
        const ref = this.ref(lost);
        const noRecordMs = (0, sleep_1.duration)(options.noRecordMs ?? 4000, 'noRecordMs');
        const known = 'state' in lost ? lost : undefined;
        if (known && FINAL.includes(known.state)) {
            stopped(ref, options.signal, known);
            return known;
        }
        const { last, noRecord, error } = await this.poll(ref, options, noRecordMs, known, lost instanceof errors_1.TradeOutcomeUnknownError ? lost : undefined);
        if (last)
            return last;
        if (noRecord)
            return undefined;
        if (known)
            return known;
        throw lost instanceof Error ? lost : error ?? new errors_1.ApiException('COMMAND_NOT_KNOWN', 'COMMAND_NOT_KNOWN: the service did not answer in time.', grpc.status.DEADLINE_EXCEEDED);
    }
    ref(given) {
        if (!given || typeof given.operation !== 'string' || !given.operation || typeof given.clientRequestId !== 'string' || !given.clientRequestId) {
            throw new TypeError('give a Command, a TradeOutcomeUnknownError or { operation, clientRequestId }');
        }
        const { operation, clientRequestId, orderType } = given;
        let connectionId = given.connectionId;
        if (connectionId && !(0, TradeLockerAccount_1.isHeader)(connectionId))
            throw new TypeError('connectionId must be printable text');
        if (connectionId)
            connectionId = (0, TradeLockerAccount_1.normalId)(connectionId);
        if (connectionId === undefined) {
            const sent = this.account.sentOn(operation, clientRequestId);
            if (sent.length > 1) {
                throw new errors_1.ApiException('AMBIGUOUS_REQUEST_ID', `AMBIGUOUS_REQUEST_ID: ${clientRequestId} was used on ${sent.length} connections; give the connectionId.`, grpc.status.FAILED_PRECONDITION, undefined, true);
            }
            connectionId = sent[0] ?? this.account.id;
        }
        return { operation, clientRequestId, connectionId, orderType };
    }
    async poll(ref, options, noRecordMs, known, lost) {
        const { signal } = options;
        const until = Date.now() + (0, sleep_1.duration)(options.timeoutMs ?? 45000, 'timeoutMs');
        let last, error, missingSince = 0, pause = 250;
        for (;;) {
            const left = until - Date.now();
            try {
                const command = await this.account.getCommand(ref.operation, ref.clientRequestId, {
                    signal, [TradeLockerAccount_1.LEASE]: { id: ref.connectionId, version: -1 }, timeoutMs: Math.min(this.account.callTimeoutMs, Math.max(left, 250)),
                });
                last = ref.orderType ? (0, errors_1.hide)({ ...command, orderType: ref.orderType }, 'connectionId', command.connectionId) : command;
                missingSince = 0;
                stopped(ref, signal, last, lost);
                if (FINAL.includes(last.state))
                    return { last };
                const type = ref.orderType ?? last.confirmedOrder?.type;
                if (last.state === messages_1.CommandState.SUBMITTED && last.orderId && (type === 'limit' || type === 'stop'))
                    return { last };
            }
            catch (e) {
                // The caller stopped, or something in this program went wrong: the trade was sent, so its id must not be lost.
                if (!(e instanceof errors_1.ApiException) || e.nothingSent || signal?.aborted)
                    throw unknown(ref, e, last ?? known, lost);
                if (e.statusCode === grpc.status.NOT_FOUND && e.message === 'Command not found.') {
                    // The trade may still be on its way to the service, so one "no record" is not believed at once.
                    if (noRecordMs === undefined)
                        throw unknown(ref, e, last ?? known, lost);
                    missingSince ||= Date.now();
                    if (Date.now() - missingSince >= noRecordMs)
                        return { last, noRecord: true };
                }
                else {
                    missingSince = 0;
                    // The QUESTION was refused, not the trade: the outcome stays unknown, with the reason as its cause.
                    if (e.isRefusal && e.code !== 'RATE_LIMITED') {
                        const refused = new errors_1.TradeOutcomeUnknownError(ref.operation, ref.clientRequestId, ref.connectionId, e, ref.orderType);
                        refused.command = last ?? known ?? lost?.command;
                        throw refused;
                    }
                }
                error = e;
            }
            if (Date.now() + pause >= until)
                return { last, noRecord: missingSince > 0 && !last, error };
            try {
                await (0, sleep_1.sleep)(pause, signal);
            }
            catch (e) {
                throw unknown(ref, e, last ?? known, lost);
            }
            pause = Math.min(pause * 1.5, 2000);
        }
    }
    /**
     * Buys or sells at market, waits for the result and looks for the position. Only the position id of the command makes a position this order's:
     * another trade can open a position of the same size at the same time. Without that id `position` and `filled` are undefined and `candidates` lists
     * what appeared or changed. On a netting account the order can change an older position: then `kind` is `existing`, and `olderChanged` lists older
     * positions that are gone or smaller. Sent exactly once.
     * When the answer is lost it asks what happened; only when that stays unknown it throws TradeOutcomeUnknownError. Stopping it (signal,
     * `close()`) after the order was sent throws TradeOutcomeUnknownError too, with the last known command in `command`.
     */
    async marketAndWait(side, symbol, quantity, options = {}) {
        const { clientRequestId: given, waitMs, ...call } = options;
        const clientRequestId = given || (0, TradeLockerAccount_1.newRequestId)();
        const pinned = this.pin(call);
        const wait = { signal: pinned.signal, timeoutMs: (0, sleep_1.duration)(waitMs ?? 45000, 'waitMs') };
        const before = await (0, errors_1.tagged)(clientRequestId, pinned.connectionId, async () => {
            (0, codec_1.positiveText)(quantity, 'quantity');
            return this.positions(symbol, pinned);
        });
        let command;
        try {
            command = await this.order({ symbol, side, type: 'market', quantity, clientRequestId }, pinned);
        }
        catch (e) {
            if (!(e instanceof errors_1.TradeOutcomeUnknownError) || pinned.signal?.aborted)
                throw e;
            try {
                command = await this.resolveOutcome(e, wait);
            }
            catch {
                throw e;
            }
            if (!command)
                throw e;
        }
        const ref = { operation: 'OrderSend', clientRequestId, connectionId: pinned.connectionId, orderType: 'market' };
        try {
            command = await this.waitForResult(command, wait);
        }
        catch (e) {
            throw unknown(ref, e, command);
        }
        if (command.state === messages_1.CommandState.REJECTED || command.state === messages_1.CommandState.EXPIRED_BEFORE_DISPATCH)
            return { command, candidates: [], olderChanged: [] };
        const until = Date.now() + 5000;
        for (;;) {
            try {
                const timeoutMs = Math.min(this.account.callTimeoutMs, Math.max(until - Date.now(), 1000));
                const result = compare(command, side, quantity, before, await this.positions(symbol, { ...pinned, timeoutMs }));
                stopped(ref, pinned.signal, command);
                // With an id: until that position is visible. Without: until something changed. At most 5 seconds.
                if (result.position || (!ownPosition(command) && (result.candidates.length || result.olderChanged.length)) || Date.now() >= until)
                    return result;
            }
            catch (e) {
                if (!(e instanceof errors_1.ApiException) || e.nothingSent || pinned.signal?.aborted)
                    throw unknown(ref, e, command);
                if (Date.now() >= until || e.isRefusal)
                    return { command, candidates: [], olderChanged: [], positionsError: e };
            }
            try {
                await (0, sleep_1.sleep)(500, pinned.signal);
            }
            catch (e) {
                throw unknown(ref, e, command);
            }
        }
    }
}
exports.TradeLockerService = TradeLockerService;
/** A helper that has sent a trade was stopped: the stop is never swallowed, and the request id is never lost. */
function unknown(ref, cause, command, lost) {
    const e = lost ?? (cause instanceof errors_1.TradeOutcomeUnknownError ? cause : new errors_1.TradeOutcomeUnknownError(ref.operation, ref.clientRequestId, ref.connectionId, errors_1.ApiException.from(cause), ref.orderType));
    e.command ??= command;
    return e;
}
function stopped(ref, signal, command, lost) {
    if (signal?.aborted)
        throw unknown(ref, (0, sleep_1.cancelled)(), command, lost);
}
/** The id of the position the command itself names. */
const ownPosition = (command) => command.positionId || command.confirmedPosition?.id || undefined;
function compare(command, side, ordered, before, after) {
    const old = new Map(before.map((p) => [p.id, p]));
    const now = new Map(after.map((p) => [p.id, p]));
    const id = ownPosition(command);
    const position = id ? now.get(id) : undefined;
    const olderChanged = before.filter((p) => p.id !== position?.id).map((p) => ({ before: p, after: now.get(p.id) }))
        .filter(({ before: was, after: is }) => !is || is.side !== was.side || subtract(was.quantity, is.quantity) !== undefined)
        .map(({ before: was, after: is }) => ({ before: was, ...(is ? { after: is } : {}) }));
    const result = { command, candidates: [], olderChanged };
    if (position) {
        const was = old.get(position.id);
        const added = !was ? (position.side === side ? position.quantity : undefined)
            : position.side === side && was.side === side ? subtract(position.quantity, was.quantity) : undefined;
        result.position = position;
        result.kind = was ? 'existing' : 'new';
        // More than was ordered: somebody else added to it too, so nobody can tell which units are from this order.
        if (added !== undefined && isDecimal(added) && subtract(added, ordered) === undefined)
            result.filled = added;
        else
            result.note = 'It cannot be told which units of this position belong to the order.';
    }
    else {
        result.candidates = after.filter((p) => !old.has(p.id) || old.get(p.id).quantity !== p.quantity || old.get(p.id).side !== p.side);
        if (result.candidates.length)
            result.note = 'Positions appeared or changed, but the command names none. They can belong to other trades.';
    }
    if (olderChanged.length)
        result.note = 'An older position changed, cannot tell what this order did.';
    return result;
}
const isDecimal = (text) => text !== undefined && /^\d+(\.\d+)?$/.test(text);
/** a - b as exact decimal text, or undefined when it is not greater than zero or not known. */
function subtract(a, b) {
    if (!isDecimal(a) || !isDecimal(b))
        return undefined;
    const places = Math.max(...[a, b].map((t) => t.split('.')[1]?.length ?? 0));
    const whole = (t) => { const [i, f = ''] = t.split('.'); return BigInt(i + f.padEnd(places, '0')); };
    const d = whole(a) - whole(b);
    if (d <= 0n)
        return undefined;
    const digits = d.toString().padStart(places + 1, '0');
    const text = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}`.replace(/\.?0+$/, '') : digits;
    return text;
}
