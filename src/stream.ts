// stream.ts: one subscription that repairs itself.
//
// It reads in the background. When your loop is slower than the service you get the newest state, not old events: OnTrade and OnAccount keep the
// newest event, OnQuotes keeps the newest event of every symbol.

import * as grpc from '@grpc/grpc-js';
import { decode } from './codec';
import { ApiException } from './errors';
import { sleep } from './sleep';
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

/** Reasons after which a stream is opened again although the service gave a reason. */
const RESUBSCRIBE: readonly string[] = ['RATE_LIMITED', 'AUTHORITY_BUSY', 'ACCOUNT_RESYNCHRONIZATION_REQUIRED', 'TRADE_HISTORY_OVERFLOW_RESYNCHRONIZE'];

/** @internal */
export interface StreamSource {
  name: StreamName;
  open(): grpc.ClientReadableStream<any>;
  /** The service ended the stream with this error. */
  failed(e: ApiException): void;
  /** Throws when the connection is no longer the one the stream was started on. */
  check(): void;
  /** Waits while a Connect to another account runs on the id of this stream. */
  settled(): Promise<void>;
  connectionId: string;
  silenceMs: number;
  signal?: AbortSignal;
  onReconnect?: (event: StreamReconnect) => void;
  ended(stream: EventStream): void;
}

/** Use it with `for await`. `break`, `stop()`, `return()`, the abort signal and `close()` of the account all end it quietly, from anywhere. */
export class EventStream implements AsyncIterableIterator<StreamEvent> {
  readonly #source: StreamSource;
  readonly #pending = new Map<string, StreamEvent>();
  readonly #readers: { resolve: (r: IteratorResult<StreamEvent, undefined>) => void; reject: (e: unknown) => void }[] = [];
  readonly #stopping = new AbortController();
  #started = false;
  #over = false;
  #error: unknown;
  #call?: grpc.ClientReadableStream<any>;

  /** @internal */
  constructor(source: StreamSource) {
    this.#source = source;
    if (source.signal?.aborted) this.stop(); else source.signal?.addEventListener('abort', this.stop, { once: true });
  }

  /** Ends the stream quietly. Safe to call from anywhere, also from a signal handler, and more than once. */
  readonly stop = (): void => {
    if (this.#stopping.signal.aborted) return;
    this.#stopping.abort();
    this.#pending.clear();
    this.#end(undefined);
    this.#call?.cancel();
  };

  /** @internal Ends the subscription when its connection is no longer the one it was started on. */
  recheck(): void {
    try { this.#source.check(); } catch { this.#call?.cancel(); }
  }

  next(): Promise<IteratorResult<StreamEvent, undefined>> {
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

  return(): Promise<IteratorResult<StreamEvent, undefined>> {
    this.stop();
    return Promise.resolve({ done: true, value: undefined });
  }

  throw(error?: unknown): Promise<IteratorResult<StreamEvent, undefined>> {
    this.stop();
    return Promise.reject(error);
  }

  [Symbol.asyncIterator](): this { return this; }

  toJSON(): unknown { return { stream: this.#source.name, ended: this.#over }; }
  [Symbol.for('nodejs.util.inspect.custom')](): string { return `EventStream ${JSON.stringify(this)}`; }

  #end(error: unknown): void {
    if (this.#over) return;
    this.#over = true;
    this.#source.signal?.removeEventListener('abort', this.stop);
    this.#source.ended(this);
    const readers = this.#readers.splice(0);
    if (readers.length && error !== undefined) readers.shift()!.reject(error);
    else this.#error = error;
    for (const r of readers) r.resolve({ done: true, value: undefined });
  }

  #push(event: StreamEvent): void {
    const reader = this.#readers.shift();
    if (reader) { reader.resolve({ done: false, value: event }); return; }
    // A key keeps its place in the line, so a busy symbol cannot push itself behind the others for ever.
    this.#pending.set(this.#source.name === 'OnQuotes' && event.quote ? event.quote.symbolId : `kind:${this.#source.name === 'OnQuotes' ? event.kind : ''}`, event);
  }

  async #run(): Promise<void> {
    const { name, silenceMs, onReconnect } = this.#source;
    const over = () => this.#stopping.signal.aborted;
    let waitMs = 500;
    let attempt = 0;
    while (!over()) {
      await this.#source.settled();
      if (over()) return;
      this.#source.check();
      const call = this.#call = this.#source.open();
      call.on('error', () => { /* reported by the loop below */ });
      const events = call[Symbol.asyncIterator]();
      let silent = false;
      let cause: ApiException;
      try {
        for (;;) {
          const watchdog = setTimeout(() => { silent = true; call.cancel(); }, silenceMs);
          let next: IteratorResult<any>;
          try { next = await events.next(); } finally { clearTimeout(watchdog); }
          if (over()) return;
          this.#source.check();
          if (next.done) break;
          waitMs = 500;
          attempt = 0;
          this.#push(decode<StreamEvent>('StreamEvent', next.value));
        }
        // The service ends streams normally when it is updated; the client is expected to subscribe again.
        cause = new ApiException('STREAM_ENDED', 'STREAM_ENDED: the service ended the stream; subscribing again.', grpc.status.OK);
      } catch (e: any) {
        if (over()) return;
        this.#source.check();
        if (!silent && (!(e instanceof Error) || typeof (e as any).code !== 'number')) throw e;
        cause = silent ? new ApiException('STREAM_SILENT', `STREAM_SILENT: no event for ${silenceMs} ms; subscribing again.`, grpc.status.DEADLINE_EXCEEDED, e)
          : ApiException.from(e);
        if (!silent) this.#source.failed(cause);
        if (!silent && !resubscribes(cause)) { cause.connectionId = this.#source.connectionId; throw cause; }
      } finally {
        call.cancel();
      }
      attempt++;
      notify(onReconnect, { stream: name, attempt, waitMs, cause });
      try { await sleep(waitMs, this.#stopping.signal); } catch { return; }
      waitMs = Math.min(waitMs * 2, 10_000);
    }
  }
}

function resubscribes(e: ApiException): boolean {
  if (e.statusCode === grpc.status.UNAVAILABLE || e.statusCode === grpc.status.RESOURCE_EXHAUSTED || RESUBSCRIBE.includes(e.code)) return true;
  return !e.hasReason && (e.statusCode === grpc.status.INTERNAL || e.statusCode === grpc.status.UNKNOWN || e.statusCode === grpc.status.CANCELLED);
}

/** The caller's callback can never stop a stream. */
function notify(callback: StreamSource['onReconnect'], event: StreamReconnect): void {
  try { Promise.resolve(callback?.(event)).catch(() => { /* ignored */ }); } catch { /* ignored */ }
}
