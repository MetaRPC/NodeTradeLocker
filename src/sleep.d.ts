import { ApiException } from './errors';
export declare function cancelled(): ApiException;
/** A time in milliseconds: more than 0 and at most 2147483647 (about 24 days, the limit of a Node.js timer). */
export declare function duration(value: unknown, name: string): number;
/** Waits; rejects with CANCELLED when the signal is aborted. */
export declare function sleep(ms: number, signal?: AbortSignal): Promise<void>;
