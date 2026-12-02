import * as grpc from '@grpc/grpc-js';
import { ApiException } from './errors';

export function cancelled(): ApiException {
  const e = new ApiException('CANCELLED', 'The call was cancelled by the caller.', grpc.status.CANCELLED);
  e.nothingSent = true;
  return e;
}

/** A time in milliseconds: more than 0 and at most 2147483647 (about 24 days, the limit of a Node.js timer). */
export function duration(value: unknown, name: string): number {
  if (typeof value !== 'number' || !(value > 0) || value > 2147483647) throw new RangeError(`${name} must be a number of milliseconds from 1 to 2147483647`);
  return value;
}

/** Waits; rejects with CANCELLED when the signal is aborted. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelled());
    const done = () => { signal?.removeEventListener('abort', stop); resolve(); };
    const timer = setTimeout(done, ms);
    const stop = () => { clearTimeout(timer); reject(cancelled()); };
    signal?.addEventListener('abort', stop, { once: true });
  });
}
