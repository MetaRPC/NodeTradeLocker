import * as grpc from '@grpc/grpc-js';
import { EventStream } from './stream';
import type { StreamReconnect } from './stream';
import type { AccountSummaryReply, AuthenticationReply, AuthenticationRequest, BarsReply, BarsRequest, CancelOrderRequest, CapabilitiesReply, ClosePositionRequest, Command, ConnectionData, HistoryReply, HistoryRequest, Instrument, InstrumentsReply, JournalReply, ModifyOrderRequest, ModifyPositionRequest, PlaceOrderRequest, ProviderAccount, Quote, ReconnectData, RequiredMarginReply, RequiredMarginRequest, Snapshot } from './messages';
/** The generated gRPC clients (package/tradelocker_grpc_pb.js). */
export declare const grpcPb: any;
export interface TradeLockerAccountOptions {
    /** MetaRPC API key. Default: the environment variable MRPC_API_KEY, else TRIAL. */
    apiKey?: string;
    /** gRPC endpoint "host:port" (TLS). "http://host:port" (no TLS) is accepted only for localhost, 127.0.0.1 and [::1]. */
    grpcServer?: string;
    /** Connection id (a GUID) to use on every run. Leave it out and the SDK makes a new one for every `connect`. Trial ids are always chosen by the service. */
    id?: string;
    /** Time limit of one ordinary call in milliseconds. Default 30000. */
    callTimeoutMs?: number;
    /** A stream without any event for this many milliseconds is opened again. Default 45000, at most 2147483647. */
    streamSilenceMs?: number;
    /** Extra grpc-js channel options. The options that switch off automatic retries cannot be overridden. */
    channelOptions?: grpc.ChannelOptions;
}
export interface CallOptions {
    /** Cancels the call. A trading call or helper that has already sent a trade then throws TradeOutcomeUnknownError. */
    signal?: AbortSignal;
    /** The connection to use. Default: the connection of the account object at the moment of the call. */
    connectionId?: string;
    /** Time limit of this call in milliseconds. Default: `callTimeoutMs` of the account. */
    timeoutMs?: number;
}
export interface StreamOptions {
    /** Ends the stream quietly. */
    signal?: AbortSignal;
    /** The connection to use. Default: the connection of the account object at the moment of the call. The stream never moves to another one. */
    connectionId?: string;
    /** Called on the event loop every time the stream is about to be opened again. Errors it throws are ignored. Event sequence numbers start again. */
    onReconnect?: (event: StreamReconnect) => void;
}
/**
 * One TradeLocker sign-in on the MetaRPC cloud.
 *
 * Requests and replies are plain objects. Money, prices and quantities are decimal strings, 64-bit integers are strings.
 * An open connection is billed until `disconnect`; `close` and the end of the program do not stop it.
 */
export declare class TradeLockerAccount {
    #private;
    /** Production gRPC endpoint. */
    static readonly DEFAULT_SERVER = "tl.mrpc.pro:443";
    /** The gRPC endpoint this account talks to ("host:port"). */
    readonly grpcServer: string;
    /** The MetaRPC API key in use. */
    get apiKey(): string;
    /** Time limit of one ordinary call in milliseconds. */
    get callTimeoutMs(): number;
    set callTimeoutMs(value: number);
    /** Creates the client. No network call is made. */
    constructor(options?: TradeLockerAccountOptions);
    /** The current connection id. Set by `connect`; pass a GUID to the constructor to keep the same id on every run. */
    get id(): string;
    /**
     * Every connection this object opened, or may have opened when the answer to `connect` was lost, and did not disconnect, oldest first. Also the id
     * of the constructor as soon as any call was sent with it: it may be open from an earlier run.
     * Each one is billed until it is disconnected: see `disconnectAll`.
     */
    get connectionIds(): readonly string[];
    /** True without an own API key: about 15 minutes, 3 connections per sign-in, and the service chooses the connection ids. */
    get isTrial(): boolean;
    /** The grant of the last sign-in. Keep it to connect again without a new sign-in: `connect(accountId, grantId)`. */
    get grantId(): string;
    /** The broker accounts the last sign-in returned. */
    get accounts(): readonly ProviderAccount[];
    /** What printing and JSON show: never the key, the grant or a connection id in full. */
    toJSON(): unknown;
    /** Signs in with the TradeLocker e-mail, password and broker server. The password is sent once and not kept by this class. */
    authenticateWithPassword(email: string, password: string, server: string, options?: CallOptions): Promise<AuthenticationReply>;
    /** The raw sign-in call. Fills `grantId` and `accounts`. Not retried. */
    authenticate(request: AuthenticationRequest, options?: CallOptions): Promise<AuthenticationReply>;
    /**
     * Opens one account of the grant. Fills `id`. Not retried, and it does not close an earlier connection (see `connectionIds`).
     * When the answer is lost the connection may be open and billed: its id stays in `connectionIds`, and the next `connect` to the same account
     * uses the same id again, which is safe. The error's `connectionId` is the id that was tried. A signal only stops the waiting: the call goes on,
     * and `disconnectAll` waits for it and closes what it opened.
     */
    connect(accountId: string, grantId?: string, options?: CallOptions): Promise<ConnectionData>;
    /** The Connect call itself. It does its bookkeeping also when nobody waits for it any more. */
    private openConnection;
    /** Stops waiting when the caller aborts; the call goes on. */
    private unlessAborted;
    /** Checks the connection named by `id` without opening a new one. */
    connectByToken(options?: CallOptions): Promise<ConnectionData>;
    /** Repairs the broker link of the connection. Nothing is sent to the market. Not retried. */
    reconnect(force?: boolean, options?: CallOptions): Promise<ReconnectData>;
    /**
     * Closes a connection (default: the current one) and ends its billing. Open positions and orders stay at the broker. Not retried.
     * It takes at most 10 seconds and cannot be cancelled, so that it also works while your program is being stopped.
     */
    disconnect(connectionId?: string, options?: {
        timeoutMs?: number;
    }): Promise<void>;
    /**
     * Closes every connection of `connectionIds`, all at the same time, and ends their billing. A connection that is already
     * closed counts as done. It does not throw: it returns the ids that could not be closed. Those may still be open and billed.
     */
    disconnectAll(options?: {
        timeoutMs?: number;
    }): Promise<string[]>;
    private remember;
    private forget;
    /** After a Connect: symbol lists start again; what was started on another account under this id must not go on. */
    private renew;
    private recheckStreams;
    private state;
    /** What this deployment supports. Needs no connection. */
    getCapabilities(options?: CallOptions): Promise<CapabilitiesReply>;
    /** Balance, equity, margin and profit. A missing value means "not available", never zero. */
    accountSummary(options?: CallOptions): Promise<AccountSummaryReply>;
    /** Open positions and pending orders. */
    openedOrders(options?: CallOptions): Promise<Snapshot>;
    /**
     * Deals in a time range of at most 31 days. The service requires a limit of 1 to 1000; `hasMore` says that there are more.
     * TradeLocker usually returns only the current broker session: check `coverage` (CURRENT_PROVIDER_SESSION or REQUESTED_INTERVAL).
     */
    history(request: HistoryRequest, options?: CallOptions): Promise<HistoryReply>;
    /** Recent events and commands of this connection. */
    journal(options?: CallOptions): Promise<JournalReply>;
    /** All instruments. */
    symbols(options?: CallOptions): Promise<InstrumentsReply>;
    /** One instrument. */
    symbolInfo(symbolId: string, options?: CallOptions): Promise<Instrument>;
    /** Current bid and ask. */
    quote(symbolId: string, options?: CallOptions): Promise<Quote>;
    /** TradeLocker cannot tell the margin: this answers REQUIRED_MARGIN_UNSUPPORTED. */
    requiredMargin(request: RequiredMarginRequest, options?: CallOptions): Promise<RequiredMarginReply>;
    /** Price bars. Periods: M1 M5 M15 M30 H1 H4 D1 W1 MN1. A range of at most 31 days and a limit of 1 to 1000. */
    bars(request: BarsRequest, options?: CallOptions): Promise<BarsReply>;
    /** The stored state of a trading command. A command belongs to its connection: pass `connectionId` after a new `connect`. */
    getCommand(operation: string, clientRequestId: string, options?: CallOptions): Promise<Command>;
    /** Places an order. Quantities are UNITS, not lots. */
    orderSend(request: PlaceOrderRequest, options?: CallOptions): Promise<Command>;
    /** Cancels a pending order. */
    orderCancel(request: CancelOrderRequest, options?: CallOptions): Promise<Command>;
    /** Changes a pending order. */
    orderModify(request: ModifyOrderRequest, options?: CallOptions): Promise<Command>;
    /** Closes a position or a part of it. The quantity is required; `close` of the Sugar layer looks it up for you. */
    positionClose(request: ClosePositionRequest, options?: CallOptions): Promise<Command>;
    /** Changes the stop loss or take profit of a position. */
    positionModify(request: ModifyPositionRequest, options?: CallOptions): Promise<Command>;
    /**
     * Live quotes of 1 to 20 symbols. Subscribes again when the service ends the stream; event sequence numbers then start again.
     * When your loop is slow you get the newest quote of every symbol, not old ones.
     */
    onQuotes(symbolIds: readonly string[], options?: StreamOptions): EventStream;
    /**
     * Positions and orders. Every event is the full list. It comes on every change and is repeated while nothing changes (about 10 times a second
     * on TradeLocker, about once a second on cTrader). Compare it with the previous list to find changes. When your loop is slow you get the newest list.
     */
    onTrade(options?: StreamOptions): EventStream;
    /** Account figures, at least once a second. When your loop is slow you get the newest figures. */
    onAccount(options?: StreamOptions): EventStream;
    /** Closes the network channel and ends running streams quietly. It does not disconnect the account and does not stop billing; call `disconnect` for that. */
    close(): void;
    private metadata;
    /** Throws when nothing may be sent any more. */
    private ready;
    /**
     * While a Connect to another account is running on this id, nobody knows whose id it is. Wait for its end: after a refusal the call goes on, else
     * `ready` refuses it.
     */
    private settled;
    /** Sends one unary call exactly once. */
    private once;
    /** Up to three tries on UNAVAILABLE, all on the same connection. Only for calls that change nothing. */
    private read;
    /** A trading call: one send, and an error that says so when the answer is lost. */
    private trade;
    private noteUsed;
    /** "Not found" ends the use of the constructor id, but not while an unclear Connect may still be opening it. */
    private noteGone;
    private noteSent;
    private stream;
}
/** Text that can be sent as a header. */
export declare const isHeader: (text: unknown) => text is string;
/** A new request id: 32 hexadecimal characters. */
export declare function newRequestId(): string;
