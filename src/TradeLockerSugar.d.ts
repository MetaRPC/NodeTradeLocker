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
/** What became of one position in `closeAll`. */
export interface CloseResult {
    positionId: string;
    /** The id of the close. Use it with `getCommand('PositionClose', clientRequestId)`. */
    clientRequestId: string;
    /** The connection the close belongs to. */
    connectionId: string;
    /** False: nothing was sent for this position, because an earlier close had an unknown outcome. */
    attempted: boolean;
    /** The answer. Check its `state`: REJECTED means that the position is still open. */
    command?: Command;
    /** The error. A TradeOutcomeUnknownError means that the position may or may not be closed. */
    error?: unknown;
}
export declare class TradeLockerSugar {
    /** The service below. */
    readonly service: TradeLockerService;
    constructor(serviceOrAccount: TradeLockerService | TradeLockerAccount);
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
    /** Closes a position, or part of it when `units` is given. Without `units` it first reads the size of the position and then closes all of it. */
    close(positionId: string, units?: string, options?: TradeOptions): Promise<Command>;
    /**
     * Closes every open position (of one symbol when given), one after another, and returns one result per position. It stops sending after an
     * unknown outcome (a lost answer or the state EXECUTION_UNKNOWN); the rest is reported with `attempted: false`. It sends at most one close per
     * position and does not throw once the positions are known: look at `command.state` and `error` of every result.
     */
    closeAll(symbol?: string, options?: CallOptions): Promise<CloseResult[]>;
    private market;
    private pending;
}
