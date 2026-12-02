"use strict";
// stream.ts: one subscription that repairs itself.
//
// It reads in the background. When your loop is slower than the service you get the newest state, not old events: OnTrade and OnAccount keep the
// newest event, OnQuotes keeps the newest event of every symbol.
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
exports.EventStream = void 0;
const grpc = __importStar(require("@grpc/grpc-js"));
const codec_1 = require("./codec");
const errors_1 = require("./errors");
const sleep_1 = require("./sleep");
/** Reasons after which a stream is opened again although the service gave a reason. */
const RESUBSCRIBE = ['RATE_LIMITED', 'AUTHORITY_BUSY', 'ACCOUNT_RESYNCHRONIZATION_REQUIRED', 'TRADE_HISTORY_OVERFLOW_RESYNCHRONIZE'];
/** Use it with `for await`. `break`, `stop()`, `return()`, the abort signal and `close()` of the account all end it quietly, from anywhere. */
class EventStream {
    #source;
    #pending = new Map();
    #readers = [];
    #stopping = new AbortController();
    #started = false;
    #over = false;
    #error;
    #call;
    /** @internal */
    constructor(source) {
        this.#source = source;
        if (source.signal?.aborted)
            this.stop();
        else
            source.signal?.addEventListener('abort', this.stop, { once: true });
    }
    /** Ends the stream quietly. Safe to call from anywhere, also from a signal handler, and more than once. */
    stop = () => {
        if (this.#stopping.signal.aborted)
            return;
        this.#stopping.abort();
        this.#pending.clear();
        this.#end(undefined);
        this.#call?.cancel();
    };
    /** @internal Ends the subscription when its connection is no longer the one it was started on. */
    recheck() {
        try {
            this.#source.check();
        }
        catch {
            this.#call?.cancel();
        }
    }
    next() {
        if (!this.#started && !this.#over) {
            this.#started = true;
            this.#run().then(() => this.#end(undefined), (e) => this.#end(e));
        }
        for (const [key, value] of this.#pending) {
            this.#pending.delete(key);
            return Promise.resolve({ done: false, value });
        }
        if (this.#over) {
            const error = this.#error;
            this.#error = undefined;
            return error === undefined ? Promise.resolve({ done: true, value: undefined }) : Promise.reject(error);
        }
        return new Promise((resolve, reject) => { this.#readers.push({ resolve, reject }); });
    }
    return() {
        this.stop();
        return Promise.resolve({ done: true, value: undefined });
    }
    throw(error) {
        this.stop();
        return Promise.reject(error);
    }
    [Symbol.asyncIterator]() { return this; }
    toJSON() { return { stream: this.#source.name, ended: this.#over }; }
    [Symbol.for('nodejs.util.inspect.custom')]() { return `EventStream ${JSON.stringify(this)}`; }
    #end(error) {
        if (this.#over)
            return;
        this.#over = true;
        this.#source.signal?.removeEventListener('abort', this.stop);
        this.#source.ended(this);
        const readers = this.#readers.splice(0);
        if (readers.length && error !== undefined)
            readers.shift().reject(error);
        else
            this.#error = error;
        for (const r of readers)
            r.resolve({ done: true, value: undefined });
    }
    #push(event) {
        const reader = this.#readers.shift();
        if (reader) {
            reader.resolve({ done: false, value: event });
            return;
        }
        // A key keeps its place in the line, so a busy symbol cannot push itself behind the others for ever.
        this.#pending.set(this.#source.name === 'OnQuotes' && event.quote ? event.quote.symbolId : `kind:${this.#source.name === 'OnQuotes' ? event.kind : ''}`, event);
    }
    async #run() {
        const { name, silenceMs, onReconnect } = this.#source;
        const over = () => this.#stopping.signal.aborted;
        let waitMs = 500;
        let attempt = 0;
        while (!over()) {
            await this.#source.settled();
            if (over())
                return;
            this.#source.check();
            const call = this.#call = this.#source.open();
            call.on('error', () => { });
            const events = call[Symbol.asyncIterator]();
            let silent = false;
            let cause;
            try {
                for (;;) {
                    const watchdog = setTimeout(() => { silent = true; call.cancel(); }, silenceMs);
                    let next;
                    try {
                        next = await events.next();
                    }
                    finally {
                        clearTimeout(watchdog);
                    }
                    if (over())
                        return;
                    this.#source.check();
                    if (next.done)
                        break;
                    waitMs = 500;
                    attempt = 0;
                    this.#push((0, codec_1.decode)('StreamEvent', next.value));
                }
                // The service ends streams normally when it is updated; the client is expected to subscribe again.
                cause = new errors_1.ApiException('STREAM_ENDED', 'STREAM_ENDED: the service ended the stream; subscribing again.', grpc.status.OK);
            }
            catch (e) {
                if (over())
                    return;
                this.#source.check();
                if (!silent && (!(e instanceof Error) || typeof e.code !== 'number'))
                    throw e;
                cause = silent ? new errors_1.ApiException('STREAM_SILENT', `STREAM_SILENT: no event for ${silenceMs} ms; subscribing again.`, grpc.status.DEADLINE_EXCEEDED, e)
                    : errors_1.ApiException.from(e);
                if (!silent)
                    this.#source.failed(cause);
                if (!silent && !resubscribes(cause)) {
                    cause.connectionId = this.#source.connectionId;
                    throw cause;
                }
            }
            finally {
                call.cancel();
            }
            attempt++;
            notify(onReconnect, { stream: name, attempt, waitMs, cause });
            try {
                await (0, sleep_1.sleep)(waitMs, this.#stopping.signal);
            }
            catch {
                return;
            }
            waitMs = Math.min(waitMs * 2, 10_000);
        }
    }
}
exports.EventStream = EventStream;
function resubscribes(e) {
    if (e.statusCode === grpc.status.UNAVAILABLE || e.statusCode === grpc.status.RESOURCE_EXHAUSTED || RESUBSCRIBE.includes(e.code))
        return true;
    return !e.hasReason && (e.statusCode === grpc.status.INTERNAL || e.statusCode === grpc.status.UNKNOWN || e.statusCode === grpc.status.CANCELLED);
}
/** The caller's callback can never stop a stream. */
function notify(callback, event) {
    try {
        Promise.resolve(callback?.(event)).catch(() => { });
    }
    catch { /* ignored */ }
}
