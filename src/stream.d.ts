import { ApiException } from './errors';
import type { StreamEvent } from './messages';
export type StreamName = 'OnQuotes' | 'OnTrade' | 'OnAccount';
/** Tells you that a stream was lost, or ended by the service (code STREAM_ENDED), and is opened again. */
export interface StreamReconnect {
    /** Which stream. */
    stream: StreamName;
    /** 1 for the first lost connection since the last event. */
    attempt: number;
    /** Milliseconds until the next try. */
    waitMs: number;
    /** Why the stream ended. The code is STREAM_ENDED after a normal end and STREAM_SILENT when no event arrived for too long. */
    cause: ApiException;
}
/** Use it with `for await`. `break`, `stop()`, `return()`, the abort signal and `close()` of the account all end it quietly, from anywhere. */
export declare class EventStream implements AsyncIterableIterator<StreamEvent> {
    #private;
    /** Ends the stream quietly. Safe to call from anywhere, also from a signal handler, and more than once. */
    readonly stop: () => void;
    next(): Promise<IteratorResult<StreamEvent, undefined>>;
    return(): Promise<IteratorResult<StreamEvent, undefined>>;
    throw(error?: unknown): Promise<IteratorResult<StreamEvent, undefined>>;
    [Symbol.asyncIterator](): this;
    toJSON(): unknown;
}
