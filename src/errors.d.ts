import * as grpc from '@grpc/grpc-js';
import type { OrderType } from './messages';
/** The service refused the call, or the call failed. */
export declare class ApiException extends Error {
    /** Stable reason, for example TERMINAL_INSTANCE_NOT_FOUND, or the gRPC status name. */
    readonly code: string;
    /** The gRPC status number. */
    readonly statusCode: grpc.status;
    /** True when the service itself gave a REASON token. */
    readonly hasReason: boolean;
    /** The request id of the trading call that failed. */
    clientRequestId?: string;
    /** The connection the call was made on. After a failed `connect`: the id that was tried. */
    connectionId?: string;
    constructor(code: string, message: string, statusCode: grpc.status, cause?: unknown, hasReason?: boolean);
    /** Builds the error from a failed gRPC call. */
    static from(error: any): ApiException;
    /** The REASON of a "REASON: text" detail, or of a detail that is only the REASON. */
    static reason(detail: string): string | undefined;
    /**
     * True when the service really refused the call. Everything else (lost connections, timeouts, resets, proxy pages, texts made up by the gRPC
     * library) leaves open what happened to a trade.
     */
    get isRefusal(): boolean;
}
/**
 * A trading call lost its answer. The trade may or may not have happened. It was NOT sent again.
 * Call `resolveOutcome` of the service layer with this error, and check the open positions before doing anything else.
 */
export declare class TradeOutcomeUnknownError extends ApiException {
    /** The code, the same in every MetaRPC SDK. */
    static readonly CODE = "TRADE_OUTCOME_UNKNOWN";
    /** For example OrderSend. */
    readonly operation: string;
    /** The id to ask about. */
    clientRequestId: string;
    /** The connection the trade was sent on. Ask there, also after a new `connect`. */
    connectionId: string;
    /** The type of the lost order (OrderSend only). */
    readonly orderType?: OrderType;
    constructor(operation: string, clientRequestId: string, connectionId: string, cause: ApiException, orderType?: OrderType);
}
/** Runs a trading step. Whatever it throws carries the request id and the connection id. */
export declare function tagged<T>(clientRequestId: string, connectionId: string, step: () => Promise<T>): Promise<T>;
