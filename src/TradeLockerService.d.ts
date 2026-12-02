import { TradeOutcomeUnknownError } from './errors';
import type { CallOptions, TradeLockerAccount } from './TradeLockerAccount';
import type { BarsReply, Command, HistoryReply, Instrument, OrderType, Period, Position, Side } from './messages';
/** An order by symbol name. Quantities and prices are decimal strings; the quantity is in UNITS, not lots. */
export interface OrderRequest {
    /** Symbol name (for example EURUSD) or id. */
    symbol: string;
    side: Side;
    type: OrderType;
    quantity: string;
    /** Required for limit and stop orders. */
    price?: string;
    stopLoss?: string;
    takeProfit?: string;
    /** 8 to 100 characters of A-Z a-z 0-9 _ -. Generated when left out. */
    clientRequestId?: string;
}
/** A command to ask about: a Command, or the operation and request id. */
export interface CommandRef {
    operation: string;
    clientRequestId: string;
    /** The connection the trade was sent on. Default: where this SDK sent it. */
    connectionId?: string;
    /** Set it to `limit` or `stop` for a pending order: such an order stays SUBMITTED while it rests. */
    orderType?: OrderType;
}
export interface WaitOptions {
    signal?: AbortSignal;
    /** How long to ask, in milliseconds. Default 45000. */
    timeoutMs?: number;
}
export interface ResolveOptions extends WaitOptions {
    /** How long "no record" must last before it is believed, in milliseconds. Default 4000. */
    noRecordMs?: number;
}
/** What `marketAndWait` found. */
export interface MarketResult {
    /** The last known state. COMPLETED means "processing finished", not "fully filled". */
    command: Command;
    /**
     * The position the order opened or changed. Only a position id in the command proves that: without one it is undefined, and the positions that
     * appeared or changed are in `candidates`. Its `quantity` is the size of the WHOLE position.
     */
    position?: Position;
    /** `new`: the order opened the position. `existing`: it was there before and the order changed it (a netting account). */
    kind?: 'new' | 'existing';
    /** The units this order added to the position, never more than ordered. Undefined: cannot tell. Close only these units. */
    filled?: string;
    /** Positions of the symbol that appeared or changed while the order ran, when the command names none. They can belong to other trades. */
    candidates: Position[];
    /** Positions of the symbol that were there before and are now gone, smaller or turned round. Then `note` says so. */
    olderChanged: {
        before: Position;
        after?: Position;
    }[];
    /** A sentence for a person, when something cannot be told. */
    note?: string;
    /** Set when the positions could not be read after the trade. Then a position may be open. */
    positionsError?: unknown;
}
/** A time: milliseconds since 1970 as string or bigint, or a Date. */
export type Time = string | bigint | Date;
export declare class TradeLockerService {
    #private;
    readonly account: TradeLockerAccount;
    constructor(account: TradeLockerAccount);
    toJSON(): unknown;
    /** Account balance, or undefined when not available. */
    balance(options?: CallOptions): Promise<string | undefined>;
    /** Account equity, or undefined when not available. */
    equity(options?: CallOptions): Promise<string | undefined>;
    /**
     * Finds an instrument by name (for example EURUSD) or id. The list is kept per connection. A name in exact case wins, then a name that is
     * unique without regard to case, then an id. Several matches throw SYMBOL_AMBIGUOUS.
     */
    symbol(nameOrId: string, options?: CallOptions): Promise<Instrument>;
    /** Finds an instrument by its id only. */
    symbolById(id: string, options?: CallOptions): Promise<Instrument>;
    private lookup;
    private loadSymbols;
    /** Bid and ask of a symbol. */
    quote(symbol: string, options?: CallOptions): Promise<{
        bid?: string;
        ask?: string;
    }>;
    /** Open positions, all or of one symbol. */
    positions(symbol?: string, options?: CallOptions): Promise<Position[]>;
    /** Deals of a range of at most 31 days, up to `limit` (1 to 1000, default 1000). When `hasMore` is true ask again for a smaller range. */
    history(from: Time, to: Time, limit?: number, options?: CallOptions): Promise<HistoryReply>;
    /** Bars of a range of at most 31 days, up to `limit` (1 to 1000, default 1000). When `hasMore` is true ask again for a smaller range. */
    bars(symbol: string, period: Period, from: Time, to: Time, limit?: number, options?: CallOptions): Promise<BarsReply>;
    /** Places an order. `quantity` is in UNITS. Sent exactly once, on the connection of this moment. */
    order(order: OrderRequest, options?: CallOptions): Promise<Command>;
    /**
     * Waits for the result of a trade. It only reads; it never sends a trade. It asks on the connection the trade was sent on, also through short
     * outages, until the state is COMPLETED, REJECTED or EXPIRED_BEFORE_DISPATCH, or until the time is over. Then it returns the last known
     * command, whose state may still be open: that is neither success nor failure. A resting limit or stop order stays SUBMITTED and is
     * returned as soon as its order id is known. When you stop it (signal, `close()`), it throws TradeOutcomeUnknownError with the last known
     * command in `command`. A request id that was used on several connections needs a `connectionId`: else AMBIGUOUS_REQUEST_ID.
     */
    waitForResult(command: Command | CommandRef, options?: WaitOptions): Promise<Command>;
    /**
     * Asks what became of a trade whose answer was lost, or of a command that is not final. It only reads; it never sends the trade again, and it
     * asks on the connection the trade was sent on. Returns undefined when the service has no record of it there. That alone does not prove that
     * nothing happened: check your positions. When the service cannot be reached in time, or when you stop it, it throws the original
     * TradeOutcomeUnknownError again. When the service refuses the question, it throws a TradeOutcomeUnknownError with that reason as its cause.
     */
    resolveOutcome(lost: TradeOutcomeUnknownError | Command | CommandRef, options?: ResolveOptions): Promise<Command | undefined>;
    private ref;
    private poll;
    /**
     * Buys or sells at market, waits for the result and looks for the position. Only the position id of the command makes a position this order's:
     * another trade can open a position of the same size at the same time. Without that id `position` and `filled` are undefined and `candidates` lists
     * what appeared or changed. On a netting account the order can change an older position: then `kind` is `existing`, and `olderChanged` lists older
     * positions that are gone or smaller. Sent exactly once.
     * When the answer is lost it asks what happened; only when that stays unknown it throws TradeOutcomeUnknownError. Stopping it (signal,
     * `close()`) after the order was sent throws TradeOutcomeUnknownError too, with the last known command in `command`.
     */
    marketAndWait(side: Side, symbol: string, quantity: string, options?: CallOptions & {
        clientRequestId?: string;
        waitMs?: number;
    }): Promise<MarketResult>;
}
