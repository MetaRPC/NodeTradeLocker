"use strict";
// codec.ts: plain typed objects <-> protobuf messages.
//
// Requests are checked strictly before anything is sent: a number where a decimal string belongs, an unknown field name (for example
// `stoploss` instead of `stopLoss`) or a missing id throws a TypeError. A silently dropped field could cost money.
Object.defineProperty(exports, "__esModule", { value: true });
exports.pb = void 0;
exports.decimalText = decimalText;
exports.positiveText = positiveText;
exports.onlyKeys = onlyKeys;
exports.encode = encode;
exports.decode = decode;
const messages_1 = require("./messages");
/** The generated protobuf messages (package/tradelocker_pb.js). */
exports.pb = require('../package/tradelocker_pb');
const DECIMAL = /^-?\d+(\.\d+)?$/;
/** Returns the text when it is an exact decimal string such as "1000.5"; throws otherwise. JavaScript numbers are refused. */
function decimalText(value, name) {
    if (typeof value !== 'string' || !DECIMAL.test(value)) {
        throw new TypeError(`${name} must be a decimal string such as "1000.5", not ${typeof value === 'string' ? JSON.stringify(value) : typeof value}`);
    }
    return value;
}
/** Like decimalText, and the value must be greater than zero. */
function positiveText(value, name) {
    const text = decimalText(value, name);
    if (text.startsWith('-') || !/[1-9]/.test(text))
        throw new RangeError(`${name} must be greater than zero`);
    return text;
}
/** Throws when `given` has a field that is not in `known`. */
function onlyKeys(given, known, what) {
    if (given === null || typeof given !== 'object')
        throw new TypeError(`${what} must be an object`);
    for (const key of Object.keys(given))
        if (!known.includes(key))
            throw new TypeError(`${what} has no field "${key}" (known: ${known.join(', ')})`);
}
function decimalMessage(value, name) {
    const d = new exports.pb.DecimalValue();
    d.setValue(positiveText(value, name)); // every decimal of a request is a quantity or a price
    return d;
}
function protectionMessage(value, name) {
    onlyKeys(value, ['value', 'clear'], name);
    const change = new exports.pb.ProtectionChange();
    if (value.value != null && value.clear === undefined)
        change.setValue(decimalMessage(value.value, `${name}.value`));
    else if (value.clear === true && value.value === undefined)
        change.setClear(true);
    else
        throw new TypeError(`${name} must be { value: "price" } or { clear: true }`);
    return change;
}
function scalar(value, kind, name) {
    switch (kind) {
        case 'string':
            if (typeof value !== 'string')
                throw new TypeError(`${name} must be a string, not ${typeof value}`);
            return value;
        case 'bool':
            if (typeof value !== 'boolean')
                throw new TypeError(`${name} must be true or false`);
            return value;
        case 'int32':
            if (typeof value !== 'number' || !Number.isInteger(value) || Math.abs(value) > 0x7fffffff)
                throw new TypeError(`${name} must be a 32-bit integer`);
            return value;
        case 'int64':
            if (typeof value === 'bigint')
                return value.toString();
            if (typeof value !== 'string' || !/^-?\d+$/.test(value))
                throw new TypeError(`${name} must be a bigint or an integer string`);
            return value;
        case 'decimal': return decimalMessage(value, name);
        case 'protection': return protectionMessage(value, name);
        default: throw new TypeError(`${name} cannot be sent`);
    }
}
/** Builds the protobuf message `type` from a plain object. */
function encode(type, given) {
    const fields = messages_1.FIELDS[type];
    onlyKeys(given, Object.keys(fields), type);
    const message = new exports.pb[type]();
    for (const [key, [accessor, kind, label, required]] of Object.entries(fields)) {
        const value = given[key];
        if (value === undefined || value === null || (required && typeof value === 'string' && value.trim() === '')) {
            if (required)
                throw new TypeError(`${type}.${key} is required`);
            continue;
        }
        if (label === 'repeated') {
            if (!Array.isArray(value))
                throw new TypeError(`${type}.${key} must be an array`);
            if (value.some((v) => v === ''))
                throw new TypeError(`${type}.${key} has an empty entry`);
            message[`set${accessor}List`](value.map((v, i) => scalar(v, kind, `${type}.${key}[${i}]`)));
        }
        else
            message[`set${accessor}`](scalar(value, kind, `${type}.${key}`));
    }
    return message;
}
function plain(value, kind) {
    if (kind === 'decimal')
        return value.getValue() || undefined;
    if (kind === 'protection')
        return value.hasValue() ? { value: value.getValue().getValue() } : { clear: true };
    if (kind.startsWith('message:'))
        return decode(kind.slice(8), value);
    if (kind.startsWith('enum:'))
        return Object.entries(exports.pb[kind.slice(5)]).find(([, n]) => n === value)?.[0] ?? `UNRECOGNIZED_${value}`;
    if (kind === 'int64')
        return value === '0' ? undefined : value; // every int64 is a time: 0 means "not set"
    return value;
}
/** Turns a protobuf message into a plain object. Values the service did not send are left out. */
function decode(type, message) {
    const result = {};
    for (const [key, [accessor, kind, label]] of Object.entries(messages_1.FIELDS[type])) {
        if (label === 'repeated') {
            result[key] = message[`get${accessor}List`]().map((v) => plain(v, kind));
            continue;
        }
        const presence = message[`has${accessor}`];
        if (presence && !presence.call(message))
            continue;
        const value = plain(message[`get${accessor}`](), kind);
        if (value !== undefined)
            result[key] = value;
    }
    return result;
}
