// TradeLockerAccount.ts: layer 1 of 3. One method per API call.
//
// Reads are retried when the service is briefly unavailable. Trading calls are sent exactly once (see TradeOutcomeUnknownError).
// Every call takes its connection id when it starts. A later `connect` never moves a running call, retry or stream to another account.

import * as grpc from '@grpc/grpc-js';
import { randomUUID } from 'crypto';
import { encode, decode } from './codec';
import { ApiException, TradeOutcomeUnknownError, tagged } from './errors';
import { cancelled, sleep } from './sleep';
import type {
  AccountSummaryReply, AuthenticationReply, AuthenticationRequest, BarsReply, BarsRequest, CancelOrderRequest, CapabilitiesReply,
  ClosePositionRequest, Command, ConnectionData, HistoryReply, HistoryRequest, Instrument, InstrumentsReply, JournalReply, ModifyOrderRequest,
  ModifyPositionRequest, OrderType, PlaceOrderRequest, ProviderAccount, Quote, ReconnectData, RequiredMarginReply, RequiredMarginRequest, Snapshot,
  StreamEvent,
} from './messages';

/** The generated gRPC clients (package/tradelocker_grpc_pb.js). */
export const grpcPb: any = require('../package/tradelocker_grpc_pb');

const GUID = /^([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const CLIENT_REQUEST_ID = /^[A-Za-z0-9_-]{8,100}$/;
/** Reasons after which a stream is opened again although the service gave a reason. */
const RESUBSCRIBE: readonly string[] = ['RATE_LIMITED', 'AUTHORITY_BUSY', 'ACCOUNT_RESYNCHRONIZATION_REQUIRED', 'TRADE_HISTORY_OVERFLOW_RESYNCHRONIZE'];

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

/** "host:port" and whether TLS is used. */
function endpoint(text: string): { target: string; secure: boolean } {
  const given = text.includes('://') ? text : 'https://' + text;
  let url: URL;
  try { url = new URL(given); } catch { throw new TypeError('grpcServer must be "host:port"'); }
  const secure = url.protocol === 'https:';
  if ((!secure && url.protocol !== 'http:') || url.username || url.password || url.search || url.hash || url.pathname.replace(/\/+$/, '') || !url.hostname) {
    throw new TypeError('grpcServer must be "host:port"');
  }
  if (!secure && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new TypeError('Without TLS (http://) only localhost, 127.0.0.1 and [::1] are accepted.');
  return { target: `${url.hostname}:${url.port || (secure ? '443' : '80')}`, secure };
}

/**
 * One TradeLocker sign-in on the MetaRPC cloud.
 *
 * Requests and replies are plain objects. Money, prices and quantities are decimal strings, 64-bit integers are strings.
 * An open connection is billed until `disconnect`; `close` and the end of the program do not stop it.
 */
export class TradeLockerAccount {
  /** Production gRPC endpoint. */
  static readonly DEFAULT_SERVER = 'tl.mrpc.pro:443';

  /** The gRPC endpoint this account talks to ("host:port"). */
  readonly grpcServer: string;
  /** The MetaRPC API key in use. */
  readonly apiKey: string;
  /** Time limit of one ordinary call in milliseconds. */
  callTimeoutMs: number;

  private connection: string;
  private readonly givenId: string;
  private readonly opened: string[] = [];
  private grant = '';
  private providerAccounts: ProviderAccount[] = [];
  private readonly secure: boolean;
  private readonly streamSilenceMs: number;
  private readonly channel: grpc.Channel;
  private readonly clients: Record<string, any> = {};
  private readonly openStreams = new Set<grpc.ClientReadableStream<any>>();
  private closed = false;
  private readonly closing = new AbortController();

  /** Creates the client. No network call is made. */
  constructor(options: TradeLockerAccountOptions = {}) {
    const key = options.apiKey?.trim() || process.env.MRPC_API_KEY?.trim();
    this.apiKey = key || 'TRIAL';
    const { target, secure } = endpoint(options.grpcServer?.trim() || TradeLockerAccount.DEFAULT_SERVER);
    this.grpcServer = target;
    this.secure = secure;
    if (options.id && !GUID.test(options.id)) throw new TypeError('The connection id must be a GUID.');
    this.givenId = this.connection = options.id ?? '';
    this.callTimeoutMs = options.callTimeoutMs ?? 30000;
    this.streamSilenceMs = options.streamSilenceMs ?? 45000;
    this.channel = new grpc.Channel('dns:' + target, secure ? grpc.credentials.createSsl() : grpc.credentials.createInsecure(), {
      // After a long outage grpc-js would wait up to two minutes before it tries again. Every call fails during that wait.
      'grpc.initial_reconnect_backoff_ms': 500,
      'grpc.max_reconnect_backoff_ms': 5000,
      // A network link can die without a word. The ping finds that out.
      'grpc.keepalive_time_ms': 20000,
      'grpc.keepalive_timeout_ms': 10000,
      'grpc.keepalive_permit_without_calls': 1,
      ...options.channelOptions,
      // grpc-js must never send a call a second time on its own: not by a retry policy of a service config and not by its "transparent" retry.
      // This SDK retries reads itself. A trading call is sent exactly once.
      'grpc.enable_retries': 0,
      'grpc.service_config_disable_resolution': 1,
    });
    for (const name of ['Authentication', 'Connection', 'AccountHelper', 'MarketInfo', 'TradingHelper', 'QuoteHistory', 'SubscriptionService', 'Capabilities']) {
      this.clients[name] = new grpcPb[`${name}Client`](target, null, { channelOverride: this.channel });
    }
  }

  /** The current connection id. Set by `connect`; pass a GUID to the constructor to keep the same id on every run. */
  get id(): string { return this.connection; }
  /** Every connection this object opened and did not disconnect, oldest first. Each one is billed until `disconnect(connectionId)`. */
  get connectionIds(): readonly string[] { return [...this.opened]; }
  /** True without an own API key: about 15 minutes, 3 connections per sign-in, and the service chooses the connection ids. */
  get isTrial(): boolean { return this.apiKey === 'TRIAL'; }
  /** The grant of the last sign-in. Keep it to connect again without a new sign-in: `connect(accountId, grantId)`. */
  get grantId(): string { return this.grant; }
  /** The broker accounts the last sign-in returned. */
  get accounts(): readonly ProviderAccount[] { return this.providerAccounts; }

  // ---------------------------------------------------------------- sign-in

  /** Signs in with the TradeLocker e-mail, password and broker server. The password is sent once and not kept by this class. */
  authenticateWithPassword(email: string, password: string, server: string, options?: CallOptions): Promise<AuthenticationReply> {
    return this.authenticate({ email, password, server }, options);
  }

  /** The raw sign-in call. Fills `grantId` and `accounts`. Not retried. */
  async authenticate(request: AuthenticationRequest, options?: CallOptions): Promise<AuthenticationReply> {
    const reply = await this.once<AuthenticationReply>('Authentication', 'authenticate', encode('AuthenticationRequest', request), 'AuthenticationReply', '', options);
    this.grant = reply.grantId;
    this.providerAccounts = [...reply.accounts];
    return reply;
  }

  /**
   * Opens one account of the grant. Fills `id`. Not retried, and it does not close an earlier connection (see `connectionIds`).
   * When the answer is lost, the error's `connectionId` is the id that was tried. Give it as `connectionId` option to repeat the call safely,
   * or pass it to `disconnect`.
   */
  async connect(accountId: string, grantId?: string, options: CallOptions = {}): Promise<ConnectionData> {
    const message = encode('ConnectRequest', { accountId, grantId: grantId ?? this.grant });
    const tried = options.connectionId || this.givenId || randomUUID();
    if (!GUID.test(tried)) throw new TypeError('The connection id must be a GUID.');
    let data: ConnectionData;
    try {
      data = present((await this.once<{ data?: ConnectionData }>('Connection', 'connect', message, 'ConnectionReply', tried, options)).data);
    } catch (e) {
      if (e instanceof ApiException) e.connectionId ??= tried;
      throw e;
    }
    if (grantId !== undefined) this.grant = grantId;
    this.remember(data.id);
    this.connection = data.id;
    return data;
  }

  /** Checks the connection named by `id` without opening a new one. */
  async connectByToken(options?: CallOptions): Promise<ConnectionData> {
    const data = present((await this.read<{ data?: ConnectionData }>('Connection', 'connectByToken', encode('Empty', {}), 'ConnectionReply', options)).data);
    this.remember(data.id);
    return data;
  }

  /** Repairs the broker link of the connection. Nothing is sent to the market. Not retried. */
  async reconnect(force = false, options: CallOptions = {}): Promise<ReconnectData> {
    const message = encode('ReconnectRequest', force ? { forceReconnection: true } : {});
    return present((await this.once<{ data?: ReconnectData }>('Connection', 'reconnect', message, 'ReconnectReply', this.using(options), options)).data);
  }

  /** Closes a connection (default: the current one) and ends its billing. Open positions and orders stay at the broker. Not retried. */
  async disconnect(connectionId?: string, options: CallOptions = {}): Promise<void> {
    if (connectionId !== undefined && typeof connectionId !== 'string') throw new TypeError('disconnect takes a connection id');
    const target = connectionId ?? this.using(options);
    const forget = () => { const at = this.opened.indexOf(target); if (at >= 0) this.opened.splice(at, 1); };
    try { await this.once('Connection', 'disconnect', encode('Empty', {}), 'Empty', target, options); } catch (e) {
      if (e instanceof ApiException && e.code === 'TERMINAL_INSTANCE_NOT_FOUND') forget(); // it is already closed
      throw e;
    }
    forget();
  }

  private remember(id: string): void {
    if (id && !this.opened.includes(id)) this.opened.push(id);
  }

  // ---------------------------------------------------------------- reads

  /** What this deployment supports. Needs no connection. */
  getCapabilities(options?: CallOptions): Promise<CapabilitiesReply> {
    return this.read('Capabilities', 'getCapabilities', encode('Empty', {}), 'CapabilitiesReply', options);
  }
  /** Balance, equity, margin and profit. A missing value means "not available", never zero. */
  accountSummary(options?: CallOptions): Promise<AccountSummaryReply> {
    return this.read('AccountHelper', 'accountSummary', encode('Empty', {}), 'AccountSummaryReply', options);
  }
  /** Open positions and pending orders. */
  openedOrders(options?: CallOptions): Promise<Snapshot> {
    return this.read('AccountHelper', 'openedOrders', encode('Empty', {}), 'Snapshot', options);
  }
  /**
   * Deals in a time range of at most 31 days. The service requires a limit of 1 to 1000; `hasMore` says that there are more.
   * TradeLocker usually returns only the current broker session: check `coverage` (CURRENT_PROVIDER_SESSION or REQUESTED_INTERVAL).
   */
  async history(request: HistoryRequest, options?: CallOptions): Promise<HistoryReply> {
    return this.read('AccountHelper', 'history', encode('HistoryRequest', request), 'HistoryReply', options);
  }
  /** Recent events and commands of this connection. */
  journal(options?: CallOptions): Promise<JournalReply> {
    return this.read('AccountHelper', 'journal', encode('Empty', {}), 'JournalReply', options);
  }
  /** All instruments. */
  symbols(options?: CallOptions): Promise<InstrumentsReply> {
    return this.read('MarketInfo', 'symbols', encode('Empty', {}), 'InstrumentsReply', options);
  }
  /** One instrument. */
  async symbolInfo(symbolId: string, options?: CallOptions): Promise<Instrument> {
    return this.read('MarketInfo', 'symbolInfo', encode('SymbolRequest', { symbolId }), 'Instrument', options);
  }
  /** Current bid and ask. */
  async quote(symbolId: string, options?: CallOptions): Promise<Quote> {
    return this.read('MarketInfo', 'quote', encode('SymbolRequest', { symbolId }), 'Quote', options);
  }
  /** TradeLocker cannot tell the margin: this answers REQUIRED_MARGIN_UNSUPPORTED. */
  async requiredMargin(request: RequiredMarginRequest, options?: CallOptions): Promise<RequiredMarginReply> {
    return this.read('MarketInfo', 'requiredMargin', encode('RequiredMarginRequest', request), 'RequiredMarginReply', options);
  }
  /** Price bars. Periods: M1 M5 M15 M30 H1 H4 D1 W1 MN1. A range of at most 31 days and a limit of 1 to 1000. */
  async bars(request: BarsRequest, options?: CallOptions): Promise<BarsReply> {
    return this.read('QuoteHistory', 'bars', encode('BarsRequest', request), 'BarsReply', options);
  }
  /** The stored state of a trading command. A command belongs to its connection: pass `connectionId` after a new `connect`. */
  async getCommand(operation: string, clientRequestId: string, options: CallOptions = {}): Promise<Command> {
    const connectionId = this.using(options);
    const command = await this.read<Command>('TradingHelper', 'getCommand', encode('GetCommandRequest', { operation, clientRequestId }), 'Command', { ...options, connectionId });
    return { ...command, connectionId };
  }

  // ---------------------------------------------------------------- trading: sent exactly once, never replayed

  /** Places an order. Quantities are UNITS, not lots. */
  async orderSend(request: PlaceOrderRequest, options?: CallOptions): Promise<Command> {
    return this.trade('OrderSend', 'PlaceOrderRequest', request, options);
  }
  /** Cancels a pending order. */
  async orderCancel(request: CancelOrderRequest, options?: CallOptions): Promise<Command> {
    return this.trade('OrderCancel', 'CancelOrderRequest', request, options);
  }
  /** Changes a pending order. */
  async orderModify(request: ModifyOrderRequest, options?: CallOptions): Promise<Command> {
    return this.trade('OrderModify', 'ModifyOrderRequest', request, options);
  }
  /** Closes a position or a part of it. The quantity is required; `close` of the Sugar layer looks it up for you. */
  async positionClose(request: ClosePositionRequest, options?: CallOptions): Promise<Command> {
    return this.trade('PositionClose', 'ClosePositionRequest', request, options);
  }
  /** Changes the stop loss or take profit of a position. */
  async positionModify(request: ModifyPositionRequest, options?: CallOptions): Promise<Command> {
    return this.trade('PositionModify', 'ModifyPositionRequest', request, options);
  }

  // ---------------------------------------------------------------- streams

  /** Live quotes of 1 to 20 symbols. Subscribes again when the service ends the stream; event sequence numbers then start again. */
  onQuotes(symbolIds: readonly string[], options: StreamOptions = {}): AsyncGenerator<StreamEvent, void, undefined> {
    if (!Array.isArray(symbolIds) || symbolIds.length < 1 || symbolIds.length > 20) throw new TypeError('Subscribe to 1 to 20 symbols.');
    return this.stream('OnQuotes', encode('SubscribeRequest', { symbolIds }), options, options.connectionId ?? this.connection);
  }
  /**
   * Positions and orders. Every event is the full list. It comes on every change and is repeated while nothing changes (about 10 times a second
   * on TradeLocker, about once a second on cTrader). Compare it with the previous list to find changes.
   */
  onTrade(options: StreamOptions = {}): AsyncGenerator<StreamEvent, void, undefined> {
    return this.stream('OnTrade', encode('Empty', {}), options, options.connectionId ?? this.connection);
  }
  /** Account figures, at least once a second. */
  onAccount(options: StreamOptions = {}): AsyncGenerator<StreamEvent, void, undefined> {
    return this.stream('OnAccount', encode('Empty', {}), options, options.connectionId ?? this.connection);
  }

  /** Closes the network channel and ends running streams quietly. It does not disconnect the account and does not stop billing; call `disconnect` for that. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.closing.abort();
    for (const call of this.openStreams) call.cancel();
    this.channel.close();
  }

  // ---------------------------------------------------------------- plumbing

  private using(options: CallOptions | undefined): string { return options?.connectionId ?? this.connection; }

  private metadata(id: string): grpc.Metadata {
    const metadata = new grpc.Metadata();
    metadata.set('apikey', this.apiKey);
    if (id) metadata.set('id', id);
    return metadata;
  }

  /** Throws when nothing may be sent any more. */
  private ready(signal?: AbortSignal): void {
    if (this.closed) throw new ApiException('CLIENT_CLOSED', 'CLIENT_CLOSED: close() was called on this account.', grpc.status.FAILED_PRECONDITION, undefined, true);
    if (signal?.aborted) throw cancelled();
  }

  /** Sends one unary call exactly once. */
  private async once<T>(service: string, method: string, request: any, reply: string, id: string, options: CallOptions = {}): Promise<T> {
    this.ready(options.signal);
    const message = await new Promise<any>((resolve, reject) => {
      const deadline = Date.now() + (options.timeoutMs ?? this.callTimeoutMs);
      const call = this.clients[service][method](request, this.metadata(id), { deadline }, (error: any, value: any) => {
        options.signal?.removeEventListener('abort', abort);
        if (error) reject(ApiException.from(error)); else resolve(value);
      });
      const abort = () => call.cancel();
      options.signal?.addEventListener('abort', abort, { once: true });
    });
    return decode<T>(reply, message);
  }

  /** Up to three tries on UNAVAILABLE, all on the same connection. Only for calls that change nothing. */
  private async read<T>(service: string, method: string, request: any, reply: string, options: CallOptions = {}): Promise<T> {
    const id = this.using(options);
    for (let attempt = 1; ; attempt++) {
      try { return await this.once<T>(service, method, request, reply, id, options); } catch (e) {
        if (!(e instanceof ApiException) || e.statusCode !== grpc.status.UNAVAILABLE || attempt >= 3) throw e;
        await sleep(250 * attempt, options.signal);
      }
    }
  }

  /** A trading call: one send, and an error that says so when the answer is lost. */
  private trade(operation: string, type: string, request: object, options: CallOptions = {}): Promise<Command> {
    const connectionId = this.using(options);
    const given = (request as any)?.clientRequestId;
    const clientRequestId: any = given === undefined || given === null || given === '' ? newRequestId() : given;
    if (typeof clientRequestId !== 'string' || !CLIENT_REQUEST_ID.test(clientRequestId)) throw new TypeError('clientRequestId must be 8 to 100 characters of A-Z a-z 0-9 _ -');
    return tagged(clientRequestId, connectionId, async () => {
      const order = type === 'PlaceOrderRequest' ? request as PlaceOrderRequest : undefined;
      if (order?.type === 'market' && order.price !== undefined && order.price !== null) throw new TypeError('a market order has no price');
      const orderType: OrderType | undefined = order?.type;
      const message = encode(type, { ...request, clientRequestId });
      this.ready(options.signal);
      try {
        const command = await this.once<Command>('TradingHelper', operation[0].toLowerCase() + operation.slice(1), message, 'Command', connectionId, options);
        if (!command.operation && command.state === 'COMMAND_STATE_UNSPECIFIED') throw new ApiException('UNKNOWN', 'The answer was empty.', grpc.status.UNKNOWN);
        return { ...command, connectionId, ...(orderType ? { orderType } : {}) };
      } catch (e) {
        if (e instanceof ApiException && e.isRefusal) throw e;
        throw new TradeOutcomeUnknownError(operation, clientRequestId, connectionId, ApiException.from(e), orderType);
      }
    });
  }

  private async *stream(name: StreamReconnect['stream'], request: any, options: StreamOptions, id: string): AsyncGenerator<StreamEvent, void, undefined> {
    const { signal, onReconnect } = options;
    const method = name[0].toLowerCase() + name.slice(1);
    const over = () => this.closed || signal?.aborted === true;
    let waitMs = 500;
    let attempt = 0;
    while (!over()) {
      const call: grpc.ClientReadableStream<any> = this.clients.SubscriptionService[method](request, this.metadata(id));
      const abort = () => call.cancel();
      call.on('error', () => { /* reported by the loop below */ });
      signal?.addEventListener('abort', abort, { once: true });
      this.openStreams.add(call);
      const events = call[Symbol.asyncIterator]();
      let silent = false;
      let cause: ApiException;
      try {
        for (;;) {
          // The watchdog counts only the time spent waiting for the service, not the time the caller needs for an event.
          const watchdog = setTimeout(() => { silent = true; call.cancel(); }, this.streamSilenceMs);
          let next: IteratorResult<any>;
          try { next = await events.next(); } finally { clearTimeout(watchdog); }
          if (over()) return;
          if (next.done) break;
          waitMs = 500;
          attempt = 0;
          yield decode<StreamEvent>('StreamEvent', next.value);
          if (over()) return;
        }
        // The service ends streams normally when it is updated; the client is expected to subscribe again.
        cause = new ApiException('STREAM_ENDED', 'STREAM_ENDED: the service ended the stream; subscribing again.', grpc.status.OK);
      } catch (e: any) {
        if (over()) return;
        if (!silent && (!(e instanceof Error) || typeof (e as any).code !== 'number')) throw e;
        cause = silent ? new ApiException('STREAM_SILENT', `STREAM_SILENT: no event for ${this.streamSilenceMs} ms; subscribing again.`, grpc.status.DEADLINE_EXCEEDED, e)
          : ApiException.from(e);
        if (!silent && !resubscribes(cause)) { cause.connectionId = id; throw cause; }
      } finally {
        this.openStreams.delete(call);
        signal?.removeEventListener('abort', abort);
        call.cancel();
      }
      attempt++;
      notify(onReconnect, { stream: name, attempt, waitMs, cause });
      const stop = new AbortController();
      const end = () => stop.abort();
      signal?.addEventListener('abort', end, { once: true });
      this.closing.signal.addEventListener('abort', end, { once: true });
      if (over()) end();
      try { await sleep(waitMs, stop.signal); } catch { return; } finally {
        signal?.removeEventListener('abort', end);
        this.closing.signal.removeEventListener('abort', end);
      }
      waitMs = Math.min(waitMs * 2, 10_000);
    }
  }
}

/** A new request id: 32 hexadecimal characters. */
export function newRequestId(): string { return randomUUID().replace(/-/g, ''); }

function resubscribes(e: ApiException): boolean {
  if (e.statusCode === grpc.status.UNAVAILABLE || e.statusCode === grpc.status.RESOURCE_EXHAUSTED || RESUBSCRIBE.includes(e.code)) return true;
  return !e.hasReason && (e.statusCode === grpc.status.INTERNAL || e.statusCode === grpc.status.UNKNOWN || e.statusCode === grpc.status.CANCELLED);
}

/** The caller's callback can never stop a stream. */
function notify(callback: StreamOptions['onReconnect'], event: StreamReconnect): void {
  try { Promise.resolve(callback?.(event)).catch(() => { /* ignored */ }); } catch { /* ignored */ }
}

function present<T>(data: T | undefined): T {
  if (data === undefined) throw new ApiException('EMPTY_REPLY', 'EMPTY_REPLY: the service answered without data.', grpc.status.INTERNAL);
  return data;
}
