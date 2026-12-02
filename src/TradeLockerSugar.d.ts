import type { CloseResult } from './errors';
import { TradeLockerAccount } from './TradeLockerAccount';
import type { CallOptions } from './TradeLockerAccount';
import { TradeLockerService } from './TradeLockerService';
import type { MarketResult } from './TradeLockerService';
import type { Command } from './messages';
export interface TradeOptions extends CallOptions {
    /** 8 to 100 characters of A-Z a-z 0-9 _ -. Generated when left out. */
    clientRequestId?: string;
}
export interface PendingOptions extends TradeOptions {
    stopLoss?: string;
    takeProfit?: string;
}
export interface MarketWaitOptions extends TradeOptions {
    /** How long to wait for the result, in milliseconds. Default 45000. */
    waitMs?: number;
}
export declare class TradeLockerSugar {
    /** The service below. */
    readonly service: TradeLockerService;
    constructor(serviceOrAccount: TradeLockerService | TradeLockerAccount);
    toJSON(): unknown;
    /** Buys at market. */
    buyMarket(symbol: string, units: string, options?: TradeOptions): Promise<Command>;
    /** Sells at market. */
    sellMarket(symbol: string, units: string, options?: TradeOptions): Promise<Command>;
    /** Buys at market, waits for the result and finds the position with its real size (see `MarketResult`). */
    buyMarketAndWait(symbol: string, units: string, options?: MarketWaitOptions): Promise<MarketResult>;
    /** Sells at market, waits for the result and finds the position with its real size (see `MarketResult`). */
    sellMarketAndWait(symbol: string, units: string, options?: MarketWaitOptions): Promise<MarketResult>;
    /** Places a buy limit. */
    buyLimit(symbol: string, units: string, price: string, options?: PendingOptions): Promise<Command>;
    /** Places a sell limit. */
    sellLimit(symbol: string, units: string, price: string, options?: PendingOptions): Promise<Command>;
    /** Places a buy stop. */
    buyStop(symbol: string, units: string, price: string, options?: PendingOptions): Promise<Command>;
    /** Places a sell stop. */
    sellStop(symbol: string, units: string, price: string, options?: PendingOptions): Promise<Command>;
    /** Sets the stop loss and/or take profit of a position. A value left out is not changed. */
    protect(positionId: string, options: PendingOptions): Promise<Command>;
    /** Removes the stop loss and the take profit of a position, or only one of them: `clearProtection(id, true, false)` removes the stop loss. */
    clearProtection(positionId: string, stopLoss?: boolean, takeProfit?: boolean, options?: TradeOptions): Promise<Command>;
    /**
     * Closes a position, or part of it when `units` is given. `close(id)` (or `close(id, 'all')`) first reads the size of the position and then closes
     * ALL of it, on a netting account also units that were there before your order. An undefined `units` is refused, so that an unknown size can
     * never mean "everything".
     */
    close(positionId: string, units?: string | 'all', options?: TradeOptions): Promise<Command>;
    /**
     * Closes every open position (of one symbol when given), one after another, and returns one result per position. It sends at most one close per
     * position. It stops sending after an unknown outcome (a lost answer or the state EXECUTION_UNKNOWN); the rest is reported with
     * `attempted: false`. Look at `command.state` and `error` of every result: an error does not throw.
     * Only when you stop it (signal, `close()` of the account) it throws, with the results so far in `results` of the error: TradeOutcomeUnknownError
     * when a close was sent (it names the newest close without a final answer), else an ApiException.
     */
    closeAll(symbol?: string, options?: CallOptions): Promise<CloseResult[]>;
    private market;
    private pending;
}
