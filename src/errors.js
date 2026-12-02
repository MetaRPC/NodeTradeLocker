"use strict";
// errors.ts: the error types every layer throws.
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
exports.TradeOutcomeUnknownError = exports.ApiException = exports.masked = void 0;
exports.hide = hide;
exports.commandToPlain = commandToPlain;
exports.tagged = tagged;
const grpc = __importStar(require("@grpc/grpc-js"));
/** Statuses a service uses to refuse a call. The gRPC library itself makes up PERMISSION_DENIED and UNAUTHENTICATED too, see MADE_UP. */
const REFUSALS = [
    grpc.status.INVALID_ARGUMENT, grpc.status.NOT_FOUND, grpc.status.ALREADY_EXISTS, grpc.status.PERMISSION_DENIED,
    grpc.status.FAILED_PRECONDITION, grpc.status.OUT_OF_RANGE, grpc.status.UNAUTHENTICATED,
];
/** Statuses that are a refusal only with a REASON token, because the gRPC library also makes them up (stream resets, proxy pages, large messages). */
const REFUSALS_WITH_REASON = [...REFUSALS, grpc.status.RESOURCE_EXHAUSTED, grpc.status.UNIMPLEMENTED, grpc.status.ABORTED];
/** Texts grpc-js writes itself when no gRPC status arrived. */
const MADE_UP = /^(Received HTTP status code \d|Received RST_STREAM with code |Protocol not secure enough$|Bandwidth exhausted or memory limit exceeded$|Stream refused by server$|Connection dropped$|Call cancelled$|No message received$|Too many responses received$)/;
/** @internal Sets a property that printing, JSON and log libraries do not show. */
function hide(target, name, value) {
    return Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
}
/**
 * A `Command` as a plain object with its connection id, for another process or a file. Printing, JSON and spreading a command leave the connection
 * id out. `waitForResult` and `resolveOutcome` take the plain object.
 */
function commandToPlain(command) { return { ...command, connectionId: command.connectionId }; }
/** A connection id shortened for messages. */
const masked = (id) => (id ? id.slice(0, 8) + '...' : '(none)');
exports.masked = masked;
/** The service refused the call, or the call failed. Printing it never shows a connection id in full. */
class ApiException extends Error {
    /** Stable reason, for example TERMINAL_INSTANCE_NOT_FOUND, or the gRPC status name. */
    code;
    /** The gRPC status number. */
    statusCode;
    /** True when the service itself gave a REASON token. */
    hasReason;
    /** True when the SDK stopped before anything was sent. */
    nothingSent = false;
    /** The request id of the trading call that failed. */
    clientRequestId;
    /** The connection the call was made on. After a failed `connect`: the id that was tried. Not shown when the error is printed. */
    get connectionId() { return this.#connectionId; }
    set connectionId(id) { this.#connectionId = id; }
    /** The last known command, when a wait was stopped. Not shown when the error is printed. */
    get command() { return this.#command; }
    set command(command) { this.#command = command; }
    /** The results so far, when `closeAll` was stopped. Not shown when the error is printed. */
    get results() { return this.#results; }
    set results(results) { this.#results = results; }
    #connectionId;
    #command;
    #results;
    constructor(code, message, statusCode, cause, hasReason = false) {
        super(message, cause === undefined ? undefined : { cause });
        this.name = 'ApiException';
        this.code = code;
        this.statusCode = statusCode;
        this.hasReason = hasReason;
    }
    /** Builds the error from a failed gRPC call. */
    static from(error) {
        if (error instanceof ApiException)
            return error;
        const detail = String(error?.details || error?.message || '');
        const reason = ApiException.reason(detail);
        let status = typeof error?.code === 'number' ? error.code : grpc.status.UNKNOWN;
        // grpc-js names "status OK but no reply" UNIMPLEMENTED. The service may well have done the work, so it is an INTERNAL failure.
        if (status === grpc.status.UNIMPLEMENTED && detail === 'No message received')
            status = grpc.status.INTERNAL;
        // The stream was cut without any gRPC status (a restarting service, a proxy). grpc-js makes up INTERNAL or CANCELLED for that, but it is
        // a lost connection. A cancel by the caller has another text ("Cancelled on client").
        else if ((status === grpc.status.INTERNAL && /^Received RST_STREAM with code [028]\b/.test(detail)) || (status === grpc.status.CANCELLED && detail === 'Call cancelled')) {
            status = grpc.status.UNAVAILABLE;
        }
        return new ApiException(reason ?? grpc.status[status] ?? String(status), detail, status, error, reason !== undefined);
    }
    /** The REASON of a "REASON: text" detail, or of a detail that is only the REASON. */
    static reason(detail) {
        return /^([A-Z0-9_]{3,})(?::|$)/.exec(detail)?.[1];
    }
    /** An error of the SDK itself before anything was sent. */
    static notSent(code, text, statusCode = grpc.status.FAILED_PRECONDITION) {
        const e = new ApiException(code, `${code}: ${text}`, statusCode, undefined, true);
        e.nothingSent = true;
        return e;
    }
    /**
     * True when the service really refused the call. Everything else (lost connections, timeouts, resets, proxy pages, texts made up by the gRPC
     * library) leaves open what happened to a trade.
     */
    get isRefusal() {
        if (this.hasReason)
            return REFUSALS_WITH_REASON.includes(this.statusCode);
        return REFUSALS.includes(this.statusCode) && !MADE_UP.test(this.message);
    }
    /**
     * All fields as a plain object, for another process, a worker or a file. It holds the connection id in full. `ApiException.fromPlain` builds the
     * error again. `resolveOutcome` also takes the plain object itself.
     */
    toPlain() { return this.plain(true); }
    plain(withResults) {
        const e = this;
        // closeAll puts an error into its own results: there it is written without them
        const results = !withResults ? undefined : this.results?.map((r) => ({ ...r, connectionId: r.connectionId, command: r.command && commandToPlain(r.command), error: r.error instanceof ApiException ? r.error.plain(false) : r.error && { name: r.error.name, message: r.error.message } }));
        return JSON.parse(JSON.stringify({
            name: this.name, message: this.message, code: this.code, statusCode: this.statusCode, hasReason: this.hasReason, nothingSent: this.nothingSent,
            clientRequestId: this.clientRequestId, connectionId: this.connectionId, operation: e.operation, orderType: e.orderType, command: this.command && commandToPlain(this.command), results,
        }));
    }
    /** Builds the error again from `toPlain()`. */
    static fromPlain(plain) {
        const base = new ApiException(String(plain.code), String(plain.message), plain.statusCode, undefined, plain.hasReason === true);
        const e = plain.name === 'TradeOutcomeUnknownError'
            ? new TradeOutcomeUnknownError(String(plain.operation), String(plain.clientRequestId), String(plain.connectionId ?? ''), base, plain.orderType) : base;
        e.message = String(plain.message);
        e.nothingSent = plain.nothingSent === true;
        e.clientRequestId = plain.clientRequestId;
        e.connectionId = plain.connectionId;
        e.command = plain.command;
        e.results = plain.results?.map((r) => ({ ...r, ...(r.error?.code ? { error: ApiException.fromPlain(r.error) } : {}) }));
        return e;
    }
}
exports.ApiException = ApiException;
/**
 * A trading call lost its answer, or a helper was stopped after it had sent a trade. The trade may or may not have happened. It was NOT sent again.
 * Call `resolveOutcome` of the service layer with this error, and check the open positions before doing anything else.
 */
class TradeOutcomeUnknownError extends ApiException {
    /** The code, the same in every MetaRPC SDK. */
    static CODE = 'TRADE_OUTCOME_UNKNOWN';
    /** For example OrderSend. */
    operation;
    /** The connection the trade was sent on. Ask there, also after a new `connect`. Not shown when the error is printed. */
    get connectionId() { return super.connectionId ?? ''; }
    set connectionId(id) { super.connectionId = id; }
    /** The type of the lost order (OrderSend only). */
    orderType;
    /** An unknown outcome is never a refusal, whatever its cause was. */
    get isRefusal() { return false; }
    constructor(operation, clientRequestId, connectionId, cause, orderType) {
        super(TradeOutcomeUnknownError.CODE, `${TradeOutcomeUnknownError.CODE}: ${operation} ${clientRequestId} on connection ${(0, exports.masked)(connectionId)}: the answer was lost or not awaited `
            + `(${cause.code}); it may or may not have been executed and was not sent again.`, cause.statusCode, cause);
        this.name = 'TradeOutcomeUnknownError';
        this.operation = operation;
        this.clientRequestId = clientRequestId;
        this.connectionId = connectionId;
        this.orderType = orderType;
    }
}
exports.TradeOutcomeUnknownError = TradeOutcomeUnknownError;
/** Runs a trading step. Whatever it throws carries the request id and the connection id. */
async function tagged(clientRequestId, connectionId, step) {
    try {
        return await step();
    }
    catch (e) {
        if (e instanceof Error) {
            e.clientRequestId ??= clientRequestId;
            if (e.connectionId === undefined)
                hide(e, 'connectionId', connectionId);
        }
        throw e;
    }
}
