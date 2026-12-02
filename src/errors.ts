// errors.ts: the error types every layer throws.

import * as grpc from '@grpc/grpc-js';
import type { OrderType } from './messages';

/** Statuses a service uses to refuse a call. The gRPC library itself makes up PERMISSION_DENIED and UNAUTHENTICATED too, see MADE_UP. */
const REFUSALS: readonly grpc.status[] = [
  grpc.status.INVALID_ARGUMENT, grpc.status.NOT_FOUND, grpc.status.ALREADY_EXISTS, grpc.status.PERMISSION_DENIED,
  grpc.status.FAILED_PRECONDITION, grpc.status.OUT_OF_RANGE, grpc.status.UNAUTHENTICATED,
];
/** Statuses that are a refusal only with a REASON token, because the gRPC library also makes them up (stream resets, proxy pages, large messages). */
const REFUSALS_WITH_REASON: readonly grpc.status[] = [...REFUSALS, grpc.status.RESOURCE_EXHAUSTED, grpc.status.UNIMPLEMENTED, grpc.status.ABORTED];
/** Texts grpc-js writes itself when no gRPC status arrived. */
const MADE_UP = /^(Received HTTP status code \d|Received RST_STREAM with code |Protocol not secure enough$|Bandwidth exhausted or memory limit exceeded$|Stream refused by server$|Connection dropped$|Call cancelled$|No message received$|Too many responses received$)/;

/** The service refused the call, or the call failed. */
export class ApiException extends Error {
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

  constructor(code: string, message: string, statusCode: grpc.status, cause?: unknown, hasReason = false) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ApiException';
    this.code = code;
    this.statusCode = statusCode;
    this.hasReason = hasReason;
  }

  /** Builds the error from a failed gRPC call. */
  static from(error: any): ApiException {
    if (error instanceof ApiException) return error;
    const detail = String(error?.details || error?.message || '');
    const reason = ApiException.reason(detail);
    let status: grpc.status = typeof error?.code === 'number' ? error.code : grpc.status.UNKNOWN;
    // grpc-js names "status OK but no reply" UNIMPLEMENTED. The service may well have done the work, so it is an INTERNAL failure.
    if (status === grpc.status.UNIMPLEMENTED && detail === 'No message received') status = grpc.status.INTERNAL;
    // The stream was cut without any gRPC status (a restarting service, a proxy). grpc-js makes up INTERNAL or CANCELLED for that, but it is
    // a lost connection. A cancel by the caller has another text ("Cancelled on client").
    else if ((status === grpc.status.INTERNAL && /^Received RST_STREAM with code [028]\b/.test(detail)) || (status === grpc.status.CANCELLED && detail === 'Call cancelled')) {
      status = grpc.status.UNAVAILABLE;
    }
    return new ApiException(reason ?? grpc.status[status] ?? String(status), detail, status, error, reason !== undefined);
  }

  /** The REASON of a "REASON: text" detail, or of a detail that is only the REASON. */
  static reason(detail: string): string | undefined {
    return /^([A-Z0-9_]{3,})(?::|$)/.exec(detail)?.[1];
  }

  /**
   * True when the service really refused the call. Everything else (lost connections, timeouts, resets, proxy pages, texts made up by the gRPC
   * library) leaves open what happened to a trade.
   */
  get isRefusal(): boolean {
    if (this.hasReason) return REFUSALS_WITH_REASON.includes(this.statusCode);
    return REFUSALS.includes(this.statusCode) && !MADE_UP.test(this.message);
  }
}

/**
 * A trading call lost its answer. The trade may or may not have happened. It was NOT sent again.
 * Call `resolveOutcome` of the service layer with this error, and check the open positions before doing anything else.
 */
export class TradeOutcomeUnknownError extends ApiException {
  /** The code, the same in every MetaRPC SDK. */
  static readonly CODE = 'TRADE_OUTCOME_UNKNOWN';
  /** For example OrderSend. */
  readonly operation: string;
  /** The id to ask about. */
  declare clientRequestId: string;
  /** The connection the trade was sent on. Ask there, also after a new `connect`. */
  declare connectionId: string;
  /** The type of the lost order (OrderSend only). */
  readonly orderType?: OrderType;

  constructor(operation: string, clientRequestId: string, connectionId: string, cause: ApiException, orderType?: OrderType) {
    super(TradeOutcomeUnknownError.CODE, `${TradeOutcomeUnknownError.CODE}: ${operation} ${clientRequestId} on connection ${connectionId || '(none)'} lost its answer `
      + `(${grpc.status[cause.statusCode]}); it may or may not have been executed and was not sent again.`, cause.statusCode, cause);
    this.name = 'TradeOutcomeUnknownError';
    this.operation = operation;
    this.clientRequestId = clientRequestId;
    this.connectionId = connectionId;
    this.orderType = orderType;
  }
}

/** Runs a trading step. Whatever it throws carries the request id and the connection id. */
export async function tagged<T>(clientRequestId: string, connectionId: string, step: () => Promise<T>): Promise<T> {
  try { return await step(); } catch (e: any) {
    if (e instanceof Error) {
      (e as any).clientRequestId ??= clientRequestId;
      (e as any).connectionId ??= connectionId;
    }
    throw e;
  }
}
