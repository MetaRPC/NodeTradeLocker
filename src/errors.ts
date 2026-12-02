// errors.ts: the error types every layer throws.

import * as grpc from '@grpc/grpc-js';
import type { Command, OrderType } from './messages';

/** Statuses a service uses to refuse a call. The gRPC library itself makes up PERMISSION_DENIED and UNAUTHENTICATED too, see MADE_UP. */
const REFUSALS: readonly grpc.status[] = [
  grpc.status.INVALID_ARGUMENT, grpc.status.NOT_FOUND, grpc.status.ALREADY_EXISTS, grpc.status.PERMISSION_DENIED,
  grpc.status.FAILED_PRECONDITION, grpc.status.OUT_OF_RANGE, grpc.status.UNAUTHENTICATED,
];
/** Statuses that are a refusal only with a REASON token, because the gRPC library also makes them up (stream resets, proxy pages, large messages). */
const REFUSALS_WITH_REASON: readonly grpc.status[] = [...REFUSALS, grpc.status.RESOURCE_EXHAUSTED, grpc.status.UNIMPLEMENTED, grpc.status.ABORTED];
/** Texts grpc-js writes itself when no gRPC status arrived. */
const MADE_UP = /^(Received HTTP status code \d|Received RST_STREAM with code |Protocol not secure enough$|Bandwidth exhausted or memory limit exceeded$|Stream refused by server$|Connection dropped$|Call cancelled$|No message received$|Too many responses received$)/;

/** @internal Sets a property that printing, JSON and log libraries do not show. */
export function hide<T extends object>(target: T, name: string, value: unknown): T {
  return Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
}

/**
 * A `Command` as a plain object with its connection id, for another process or a file. Printing, JSON and spreading a command leave the connection
 * id out. `waitForResult` and `resolveOutcome` take the plain object.
 */
export function commandToPlain(command: Command): Command { return { ...command, connectionId: command.connectionId }; }

/** A connection id shortened for messages. */
export const masked = (id: string | undefined): string => (id ? id.slice(0, 8) + '...' : '(none)');

/** The service refused the call, or the call failed. Printing it never shows a connection id in full. */
export class ApiException extends Error {
  /** Stable reason, for example TERMINAL_INSTANCE_NOT_FOUND, or the gRPC status name. */
  readonly code: string;
  /** The gRPC status number. */
  readonly statusCode: grpc.status;
  /** True when the service itself gave a REASON token. */
  readonly hasReason: boolean;
  /** True when the SDK stopped before anything was sent. */
  nothingSent = false;
  /** The request id of the trading call that failed. */
  clientRequestId?: string;
  /** The connection the call was made on. After a failed `connect`: the id that was tried. Not shown when the error is printed. */
  get connectionId(): string | undefined { return this.#connectionId; }
  set connectionId(id: string | undefined) { this.#connectionId = id; }
  /** The last known command, when a wait was stopped. Not shown when the error is printed. */
  get command(): Command | undefined { return this.#command; }
  set command(command: Command | undefined) { this.#command = command; }
  /** The results so far, when `closeAll` was stopped. Not shown when the error is printed. */
  get results(): CloseResult[] | undefined { return this.#results; }
  set results(results: CloseResult[] | undefined) { this.#results = results; }
  #connectionId?: string;
  #command?: Command;
  #results?: CloseResult[];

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

  /** An error of the SDK itself before anything was sent. */
  static notSent(code: string, text: string, statusCode: grpc.status = grpc.status.FAILED_PRECONDITION): ApiException {
    const e = new ApiException(code, `${code}: ${text}`, statusCode, undefined, true);
    e.nothingSent = true;
    return e;
  }

  /**
   * True when the service really refused the call. Everything else (lost connections, timeouts, resets, proxy pages, texts made up by the gRPC
   * library) leaves open what happened to a trade.
   */
  get isRefusal(): boolean {
    if (this.hasReason) return REFUSALS_WITH_REASON.includes(this.statusCode);
    return REFUSALS.includes(this.statusCode) && !MADE_UP.test(this.message);
  }

  /**
   * All fields as a plain object, for another process, a worker or a file. It holds the connection id in full. `ApiException.fromPlain` builds the
   * error again. `resolveOutcome` also takes the plain object itself.
   */
  toPlain(): Record<string, unknown> { return this.plain(true); }

  private plain(withResults: boolean): Record<string, unknown> {
    const e = this as any;
    // closeAll puts an error into its own results: there it is written without them
    const results = !withResults ? undefined : this.results?.map((r) => ({ ...r, connectionId: r.connectionId, command: r.command && commandToPlain(r.command), error: r.error instanceof ApiException ? r.error.plain(false) : r.error && { name: (r.error as any).name, message: (r.error as any).message } }));
    return JSON.parse(JSON.stringify({
      name: this.name, message: this.message, code: this.code, statusCode: this.statusCode, hasReason: this.hasReason, nothingSent: this.nothingSent,
      clientRequestId: this.clientRequestId, connectionId: this.connectionId, operation: e.operation, orderType: e.orderType, command: this.command && commandToPlain(this.command), results,
    }));
  }

  /** Builds the error again from `toPlain()`. */
  static fromPlain(plain: any): ApiException {
    const base = new ApiException(String(plain.code), String(plain.message), plain.statusCode, undefined, plain.hasReason === true);
    const e = plain.name === 'TradeOutcomeUnknownError'
      ? new TradeOutcomeUnknownError(String(plain.operation), String(plain.clientRequestId), String(plain.connectionId ?? ''), base, plain.orderType) : base;
    e.message = String(plain.message);
    e.nothingSent = plain.nothingSent === true;
    e.clientRequestId = plain.clientRequestId;
    e.connectionId = plain.connectionId;
    e.command = plain.command;
    e.results = plain.results?.map((r: any) => ({ ...r, ...(r.error?.code ? { error: ApiException.fromPlain(r.error) } : {}) }));
    return e;
  }
}

/** What became of one position in `closeAll`. */
export interface CloseResult {
  positionId: string;
  /** The id of the close. Use it with `getCommand('PositionClose', clientRequestId)`. */
  clientRequestId: string;
  /** The connection the close belongs to. Not shown when the result is printed. */
  connectionId: string;
  /** False: nothing was sent for this position. */
  attempted: boolean;
  /** The answer. Check its `state`: REJECTED means that the position is still open. */
  command?: Command;
  /** The error. A TradeOutcomeUnknownError means that the position may or may not be closed. */
  error?: unknown;
}

/**
 * A trading call lost its answer, or a helper was stopped after it had sent a trade. The trade may or may not have happened. It was NOT sent again.
 * Call `resolveOutcome` of the service layer with this error, and check the open positions before doing anything else.
 */
export class TradeOutcomeUnknownError extends ApiException {
  /** The code, the same in every MetaRPC SDK. */
  static readonly CODE = 'TRADE_OUTCOME_UNKNOWN';
  /** For example OrderSend. */
  readonly operation: string;
  /** The id to ask about. */
  declare clientRequestId: string;
  /** The connection the trade was sent on. Ask there, also after a new `connect`. Not shown when the error is printed. */
  get connectionId(): string { return super.connectionId ?? ''; }
  set connectionId(id: string) { super.connectionId = id; }
  /** The type of the lost order (OrderSend only). */
  readonly orderType?: OrderType;

  /** An unknown outcome is never a refusal, whatever its cause was. */
  get isRefusal(): boolean { return false; }

  constructor(operation: string, clientRequestId: string, connectionId: string, cause: ApiException, orderType?: OrderType) {
    super(TradeOutcomeUnknownError.CODE, `${TradeOutcomeUnknownError.CODE}: ${operation} ${clientRequestId} on connection ${masked(connectionId)}: the answer was lost or not awaited `
      + `(${cause.code}); it may or may not have been executed and was not sent again.`, cause.statusCode, cause);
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
      if ((e as any).connectionId === undefined) hide(e, 'connectionId', connectionId);
    }
    throw e;
  }
}
