import * as grpc from '@grpc/grpc-js';
import { ApiException } from './errors';
import type { AccountSummaryReply, AuthenticationReply, AuthenticationRequest, BarsReply, BarsRequest, CancelOrderRequest, CapabilitiesReply, ClosePositionRequest, Command, ConnectionData, HistoryReply, HistoryRequest, Instrument, InstrumentsReply, JournalReply, ModifyOrderRequest, ModifyPositionRequest, PlaceOrderRequest, ProviderAccount, Quote, ReconnectData, RequiredMarginReply, RequiredMarginRequest, Snapshot, StreamEvent } from './messages';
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
    /** A stream without any event for this long is opened again. Default 45000. */
    streamSilenceMs?: number;
    /** Extra grpc-js channel options. The options that switch off automatic retries cannot be overridden. */
    channelOptions?: grpc.ChannelOptions;
}
export interface CallOptions {
    /** Cancels the call. A cancelled trading call that was already sent throws TradeOutcomeUnknownError. */
    signal?: AbortSignal;
    /** The connection to use. Default: the connection of the account object at the moment of the call. */
    connectionId?: string;
    /** Time limit of this call in milliseconds. Default: `callTimeoutMs` of the account. */
    timeoutMs?: number;
}
/** Tells you that a stream was lost, or ended by the service (code STREAM_ENDED), and is opened again. */
export interface StreamReconnect {
    /** Which stream. */
    stream: 'OnQuotes' | 'OnTrade' | 'OnAccount';
    /** 1 for the first lost connection since the last event. */
    attempt: number;
    /** Milliseconds until the next try. */
    waitMs: number;
    /** Why the stream ended. The code is STREAM_ENDED after a normal end and STREAM_SILENT when no event arrived for too long. */
    cause: ApiException;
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
    /** Production gRPC endpoint. */
    static readonly DEFAULT_SERVER = "tl.mrpc.pro:443";
    /** The gRPC endpoint this account talks to ("host:port"). */
    readonly grpcServer: string;
    /** The MetaRPC API key in use. */
    readonly apiKey: string;
    /** Time limit of one ordinary call in milliseconds. */
    callTimeoutMs: number;
    private connection;
    private readonly givenId;
    private readonly opened;
    private grant;
    private providerAccounts;
    private readonly secure;
    private readonly streamSilenceMs;
    private readonly channel;
    private readonly clients;
    private readonly openStreams;
    private closed;
    private readonly closing;
    /** Creates the client. No network call is made. */
    constructor(options?: TradeLockerAccountOptions);
    /** The current connection id. Set by `connect`; pass a GUID to the constructor to keep the same id on every run. */
    get id(): string;
    /** Every connection this object opened and did not disconnect, oldest first. Each one is billed until `disconnect(connectionId)`. */
    get connectionIds(): readonly string[];
    /** True without an own API key: about 15 minutes, 3 connections per sign-in, and the service chooses the connection ids. */
    get isTrial(): boolean;
    /** The grant of the last sign-in. Keep it to connect again without a new sign-in: `connect(accountId, grantId)`. */
    get grantId(): string;
    /** The broker accounts the last sign-in returned. */
    get accounts(): readonly ProviderAccount[];
    /** Signs in with the TradeLocker e-mail, password and broker server. The password is sent once and not kept by this class. */
    authenticateWithPassword(email: string, password: string, server: string, options?: CallOptions): Promise<AuthenticationReply>;
    /** The raw sign-in call. Fills `grantId` and `accounts`. Not retried. */
    authenticate(request: AuthenticationRequest, options?: CallOptions): Promise<AuthenticationReply>;
    /**
     * Opens one account of the grant. Fills `id`. Not retried, and it does not close an earlier connection (see `connectionIds`).
     * When the answer is lost, the error's `connectionId` is the id that was tried. Give it as `connectionId` option to repeat the call safely,
     * or pass it to `disconnect`.
     */
    connect(accountId: string, grantId?: string, options?: CallOptions): Promise<ConnectionData>;
    /** Checks the connection named by `id` without opening a new one. */
    connectByToken(options?: CallOptions): Promise<ConnectionData>;
    /** Repairs the broker link of the connection. Nothing is sent to the market. Not retried. */
    reconnect(force?: boolean, options?: CallOptions): Promise<ReconnectData>;
    /** Closes a connection (default: the current one) and ends its billing. Open positions and orders stay at the broker. Not retried. */
    disconnect(connectionId?: string, options?: CallOptions): Promise<void>;
    private remember;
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
    /** Live quotes of 1 to 20 symbols. Subscribes again when the service ends the stream; event sequence numbers then start again. */
    onQuotes(symbolIds: readonly string[], options?: StreamOptions): AsyncGenerator<StreamEvent, void, undefined>;
    /**
     * Positions and orders. Every event is the full list. It comes on every change and is repeated while nothing changes (about 10 times a second
     * on TradeLocker, about once a second on cTrader). Compare it with the previous list to find changes.
     */
    onTrade(options?: StreamOptions): AsyncGenerator<StreamEvent, void, undefined>;
    /** Account figures, at least once a second. */
    onAccount(options?: StreamOptions): AsyncGenerator<StreamEvent, void, undefined>;
    /** Closes the network channel and ends running streams quietly. It does not disconnect the account and does not stop billing; call `disconnect` for that. */
    close(): void;
    private using;
    private metadata;
    /** Throws when nothing may be sent any more. */
    private ready;
    /** Sends one unary call exactly once. */
    private once;
    /** Up to three tries on UNAVAILABLE, all on the same connection. Only for calls that change nothing. */
    private read;
    /** A trading call: one send, and an error that says so when the answer is lost. */
    private trade;
    private stream;
}
/** A new request id: 32 hexadecimal characters. */
export declare function newRequestId(): string;
