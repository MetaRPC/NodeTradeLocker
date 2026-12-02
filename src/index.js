"use strict";
/*
 *  @metarpc/nodetradelocker: Node.js & TypeScript SDK for the MetaRPC TradeLocker API
 *
 *  Three layers, use any of them:
 *      TradeLockerAccount   one method per API call
 *      TradeLockerService   symbol names and plain values
 *      TradeLockerSugar     one-line trading
 */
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
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.decode = exports.encode = exports.pb = exports.EventStream = exports.commandToPlain = exports.TradeOutcomeUnknownError = exports.ApiException = void 0;
__exportStar(require("./TradeLockerAccount"), exports);
__exportStar(require("./TradeLockerService"), exports);
__exportStar(require("./TradeLockerSugar"), exports);
var errors_1 = require("./errors");
Object.defineProperty(exports, "ApiException", { enumerable: true, get: function () { return errors_1.ApiException; } });
Object.defineProperty(exports, "TradeOutcomeUnknownError", { enumerable: true, get: function () { return errors_1.TradeOutcomeUnknownError; } });
Object.defineProperty(exports, "commandToPlain", { enumerable: true, get: function () { return errors_1.commandToPlain; } });
var stream_1 = require("./stream");
Object.defineProperty(exports, "EventStream", { enumerable: true, get: function () { return stream_1.EventStream; } });
__exportStar(require("./messages"), exports);
var codec_1 = require("./codec");
Object.defineProperty(exports, "pb", { enumerable: true, get: function () { return codec_1.pb; } });
Object.defineProperty(exports, "encode", { enumerable: true, get: function () { return codec_1.encode; } });
Object.defineProperty(exports, "decode", { enumerable: true, get: function () { return codec_1.decode; } });
