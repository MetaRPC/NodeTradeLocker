import * as grpc from '@grpc/grpc-js';
import { ApiException } from './errors';

export const cancelled = () => new ApiException('CANCELLED', 'The call was cancelled by the caller.', grpc.status.CANCELLED);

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
