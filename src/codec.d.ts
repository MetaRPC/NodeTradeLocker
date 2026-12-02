/** The generated protobuf messages (package/tradelocker_pb.js). */
export declare const pb: any;
/** Returns the text when it is an exact decimal string such as "1000.5"; throws otherwise. JavaScript numbers are refused. */
export declare function decimalText(value: unknown, name: string): string;
/** Like decimalText, and the value must be greater than zero. */
export declare function positiveText(value: unknown, name: string): string;
/** Throws when `given` has a field that is not in `known`. */
export declare function onlyKeys(given: object, known: readonly string[], what: string): void;
/** Builds the protobuf message `type` from a plain object. */
export declare function encode(type: string, given: object): any;
/** Turns a protobuf message into a plain object. Values the service did not send are left out. */
export declare function decode<T>(type: string, message: any): T;
