"use strict";
// TradeLockerSugar.ts: layer 3 of 3. One-line trading helpers. Quantities are UNITS, not lots.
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
exports.TradeLockerSugar = void 0;
const grpc = __importStar(require("@grpc/grpc-js"));
const codec_1 = require("./codec");
const errors_1 = require("./errors");
const sleep_1 = require("./sleep");
const TradeLockerAccount_1 = require("./TradeLockerAccount");
const TradeLockerService_1 = require("./TradeLockerService");
const messages_1 = require("./messages");
/** A close without a final answer: its answer was lost, or its state can still change. */
const isOpen = (r) => r.error instanceof errors_1.TradeOutcomeUnknownError || (r.command !== undefined
    && r.command.state !== messages_1.CommandState.COMPLETED && r.command.state !== messages_1.CommandState.REJECTED && r.command.state !== messages_1.CommandState.EXPIRED_BEFORE_DISPATCH);
const CALL = ['signal', 'connectionId', 'timeoutMs'];
const TRADE = [...CALL, 'clientRequestId'];
const PENDING = [...TRADE, 'stopLoss', 'takeProfit'];
class TradeLockerSugar {
    /** The service below. */
    service;
    constructor(serviceOrAccount) {
        this.service = serviceOrAccount instanceof TradeLockerService_1.TradeLockerService ? serviceOrAccount : new TradeLockerService_1.TradeLockerService(serviceOrAccount);
    }
    toJSON() { return { service: this.service }; }
    [Symbol.for('nodejs.util.inspect.custom')]() { return `TradeLockerSugar ${JSON.stringify(this)}`; }
    /** Buys at market. */
    async buyMarket(symbol, units, options = {}) { return this.market('buy', symbol, units, options); }
    /** Sells at market. */
    async sellMarket(symbol, units, options = {}) { return this.market('sell', symbol, units, options); }
    /** Buys at market, waits for the result and finds the position with its real size (see `MarketResult`). */
    async buyMarketAndWait(symbol, units, options = {}) {
        (0, codec_1.onlyKeys)(options, [...TRADE, 'waitMs'], 'options');
        return this.service.marketAndWait('buy', symbol, units, options);
    }
    /** Sells at market, waits for the result and finds the position with its real size (see `MarketResult`). */
    async sellMarketAndWait(symbol, units, options = {}) {
        (0, codec_1.onlyKeys)(options, [...TRADE, 'waitMs'], 'options');
        return this.service.marketAndWait('sell', symbol, units, options);
    }
    /** Places a buy limit. */
    async buyLimit(symbol, units, price, options = {}) { return this.pending('buy', 'limit', symbol, units, price, options); }
    /** Places a sell limit. */
    async sellLimit(symbol, units, price, options = {}) { return this.pending('sell', 'limit', symbol, units, price, options); }
    /** Places a buy stop. */
    async buyStop(symbol, units, price, options = {}) { return this.pending('buy', 'stop', symbol, units, price, options); }
    /** Places a sell stop. */
    async sellStop(symbol, units, price, options = {}) { return this.pending('sell', 'stop', symbol, units, price, options); }
    /** Sets the stop loss and/or take profit of a position. A value left out is not changed. */
    async protect(positionId, options) {
        (0, codec_1.onlyKeys)(options, PENDING, 'options');
        const { stopLoss, takeProfit, clientRequestId, ...call } = options;
        const request = { positionId, clientRequestId };
        if (stopLoss !== undefined && stopLoss !== null)
            request.stopLoss = { value: stopLoss };
        if (takeProfit !== undefined && takeProfit !== null)
            request.takeProfit = { value: takeProfit };
        if (!request.stopLoss && !request.takeProfit)
            throw new TypeError('protect needs a stopLoss, a takeProfit or both');
        return this.service.account.positionModify(request, call);
    }
    /** Removes the stop loss and the take profit of a position, or only one of them: `clearProtection(id, true, false)` removes the stop loss. */
    async clearProtection(positionId, stopLoss = true, takeProfit = true, options = {}) {
        (0, codec_1.onlyKeys)(options, TRADE, 'options');
        if (typeof stopLoss !== 'boolean' || typeof takeProfit !== 'boolean')
            throw new TypeError('stopLoss and takeProfit must be true or false');
        if (!stopLoss && !takeProfit)
            throw new TypeError('nothing to clear');
        const { clientRequestId, ...call } = options;
        const request = { positionId, clientRequestId };
        if (stopLoss)
            request.stopLoss = { clear: true };
        if (takeProfit)
            request.takeProfit = { clear: true };
        return this.service.account.positionModify(request, call);
    }
    /**
     * Closes a position, or part of it when `units` is given. `close(id)` (or `close(id, 'all')`) first reads the size of the position and then closes
     * ALL of it, on a netting account also units that were there before your order. An undefined `units` is refused, so that an unknown size can
     * never mean "everything".
     */
    async close(positionId, units = 'all', options = {}) {
        if (arguments.length > 1 && (arguments[1] === undefined || arguments[1] === null))
            throw new TypeError("units is not known. To close all of the position use close(id) or close(id, 'all').");
        (0, codec_1.onlyKeys)(options, TRADE, 'options');
        const { clientRequestId: given, ...call } = options;
        const pinned = this.service.pin(call);
        const clientRequestId = given || (0, TradeLockerAccount_1.newRequestId)();
        if (typeof positionId !== 'string' || positionId.trim() === '')
            throw new TypeError('the position id is empty');
        return (0, errors_1.tagged)(clientRequestId, pinned.connectionId, async () => {
            let quantity = units;
            if (quantity === 'all') {
                quantity = (await this.service.positions(undefined, pinned)).find((p) => p.id === positionId)?.quantity;
                if (quantity === undefined)
                    throw new errors_1.ApiException('POSITION_NOT_FOUND', 'POSITION_NOT_FOUND: ' + positionId, grpc.status.NOT_FOUND, undefined, true);
            }
            return this.service.account.positionClose({ positionId, quantity, clientRequestId }, pinned);
        });
    }
    /**
     * Closes every open position (of one symbol when given), one after another, and returns one result per position. It sends at most one close per
     * position. It stops sending after an unknown outcome (a lost answer or the state EXECUTION_UNKNOWN); the rest is reported with
     * `attempted: false`. Look at `command.state` and `error` of every result: an error does not throw.
     * Only when you stop it (signal, `close()` of the account) it throws, with the results so far in `results` of the error: TradeOutcomeUnknownError
     * when a close was sent (it names the newest close without a final answer), else an ApiException.
     */
    async closeAll(symbol, options = {}) {
        (0, codec_1.onlyKeys)(options, CALL, 'options');
        const pinned = this.service.pin(options);
        const { connectionId, signal } = pinned;
        const positions = await this.service.positions(symbol, pinned);
        const results = positions.map((p) => (0, errors_1.hide)({ positionId: p.id, clientRequestId: (0, TradeLockerAccount_1.newRequestId)(), connectionId, attempted: false }, 'connectionId', connectionId));
        let stop;
        for (const [i, result] of results.entries()) {
            if (signal?.aborted) {
                stop = (0, sleep_1.cancelled)();
                break;
            }
            try {
                result.attempted = true;
                result.command = await this.service.account.positionClose({ positionId: result.positionId, quantity: positions[i].quantity, clientRequestId: result.clientRequestId }, pinned);
                if (result.command.state === messages_1.CommandState.EXECUTION_UNKNOWN)
                    break;
            }
            catch (e) {
                result.error = e;
                if (e instanceof errors_1.TradeOutcomeUnknownError)
                    break;
                if (!(e instanceof errors_1.ApiException) || e.nothingSent)
                    result.attempted = false;
                if (e instanceof errors_1.ApiException && e.nothingSent) {
                    stop = e;
                    break;
                } // closed, cancelled, or the connection changed: the rest would end the same way
            }
        }
        if (signal?.aborted)
            stop ??= (0, sleep_1.cancelled)();
        if (stop) {
            // The error names the close whose outcome is open: the newest one without a final answer. It need not be the last one that was sent.
            const sent = results.filter((r) => r.attempted);
            const last = sent.filter(isOpen).pop() ?? sent.pop();
            const e = last ? (last.error instanceof errors_1.TradeOutcomeUnknownError ? last.error : new errors_1.TradeOutcomeUnknownError('PositionClose', last.clientRequestId, connectionId, stop)) : stop;
            e.command ??= last?.command;
            e.results = results;
            throw e;
        }
        return results;
    }
    market(side, symbol, quantity, options) {
        (0, codec_1.onlyKeys)(options, TRADE, 'options');
        const { clientRequestId, ...call } = options;
        return this.service.order({ symbol, side, type: 'market', quantity, clientRequestId }, call);
    }
    pending(side, type, symbol, quantity, price, options) {
        (0, codec_1.onlyKeys)(options, PENDING, 'options');
        const { stopLoss, takeProfit, clientRequestId, ...call } = options;
        return this.service.order({ symbol, side, type, quantity, price, stopLoss, takeProfit, clientRequestId }, call);
    }
}
exports.TradeLockerSugar = TradeLockerSugar;
