import { ApiException } from './errors';
export declare const cancelled: () => ApiException;
/** Waits; rejects with CANCELLED when the signal is aborted. */
export declare function sleep(ms: number, signal?: AbortSignal): Promise<void>;
