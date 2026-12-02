"use strict";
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
exports.cancelled = cancelled;
exports.duration = duration;
exports.sleep = sleep;
const grpc = __importStar(require("@grpc/grpc-js"));
const errors_1 = require("./errors");
function cancelled() {
    const e = new errors_1.ApiException('CANCELLED', 'The call was cancelled by the caller.', grpc.status.CANCELLED);
    e.nothingSent = true;
    return e;
}
/** A time in milliseconds: more than 0 and at most 2147483647 (about 24 days, the limit of a Node.js timer). */
function duration(value, name) {
    if (typeof value !== 'number' || !(value > 0) || value > 2147483647)
        throw new RangeError(`${name} must be a number of milliseconds from 1 to 2147483647`);
    return value;
}
/** Waits; rejects with CANCELLED when the signal is aborted. */
function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted)
            return reject(cancelled());
        const done = () => { signal?.removeEventListener('abort', stop); resolve(); };
        const timer = setTimeout(done, ms);
        const stop = () => { clearTimeout(timer); reject(cancelled()); };
        signal?.addEventListener('abort', stop, { once: true });
    });
}
