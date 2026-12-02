// TradeLockerAccount.ts: layer 1 of 3. One method per API call.
//
// Reads are retried when the service is briefly unavailable. Trading calls are sent exactly once (see TradeOutcomeUnknownError).
// Every call takes its connection id when it starts. A later `connect` never moves a running call, retry or stream to another account.

import * as grpc from '@grpc/grpc-js';
import { randomUUID } from 'crypto';
import { encode, decode } from './codec';
import { ApiException, TradeOutcomeUnknownError, hide, masked, tagged } from './errors';
import { cancelled, duration, sleep } from './sleep';
import { EventStream } from './stream';
import type { StreamName, StreamReconnect } from './stream';
import type {
  AccountSummaryReply, AuthenticationReply, AuthenticationRequest, BarsReply, BarsRequest, CancelOrderRequest, CapabilitiesReply,
  ClosePositionRequest, Command, ConnectionData, HistoryReply, HistoryRequest, Instrument, InstrumentsReply, JournalReply, ModifyOrderRequest,
  ModifyPositionRequest, OrderType, PlaceOrderRequest, ProviderAccount, Quote, ReconnectData, RequiredMarginReply, RequiredMarginRequest, Snapshot,
} from './messages';

/** The generated gRPC clients (package/tradelocker_grpc_pb.js). */
export const grpcPb: any = require('../package/tradelocker_grpc_pb');

const GUID = /^([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const CLIENT_REQUEST_ID = /^[A-Za-z0-9_-]{8,100}$/;
/** @internal The connection an operation belongs to. It is captured when the operation starts. */
export const LEASE: unique symbol = Symbol('lease');
/** @internal */
export interface Lease { readonly id: string; readonly version: number }
/** How long "not found" is not believed for an id whose Connect ended unclear: the service may still be opening it. */
const UNCLEAR_MS = 5000;

/** @internal What is known about one connection id. */
interface ConnectionState { lease: number; symbols: number; accountId?: string; createdMs?: string; unclearUntil?: number; ended?: boolean }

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
  /** @internal */
  [LEASE]?: Lease;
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
  get apiKey(): string { return this.#apiKey; }
  /** Time limit of one ordinary call in milliseconds. */
  get callTimeoutMs(): number { return this.#callTimeoutMs; }
  set callTimeoutMs(value: number) { this.#callTimeoutMs = duration(value, 'callTimeoutMs'); }

  // Private fields (#) are never printed.
  readonly #apiKey: string;
  #callTimeoutMs: number;
  #connection: string;
  readonly #givenId: string;
  /** The id of the constructor was used: it may be open, also when it was opened by an earlier run. */
  #givenUsed = false;
  readonly #opened: string[] = [];
  /** Connect calls that are running now: the id that is being tried. */
  readonly #connecting = new Map<Promise<unknown>, { tried: string; accountId: string }>();
  /** The id of an unclear Connect, per account: the next Connect to that account uses it again. */
  readonly #unclear = new Map<string, string>();
  readonly #states = new Map<string, ConnectionState>();
  /** Where trades were sent: operation and request id -> connection ids. */
  readonly #sentOn = new Map<string, Set<string>>();
  #grant = '';
  #providerAccounts: ProviderAccount[] = [];
  readonly #secure: boolean;
  readonly #streamSilenceMs: number;
  readonly #channel: grpc.Channel;
  readonly #clients: Record<string, any> = {};
  readonly #streams = new Map<EventStream, string>();
  #closed = false;

  /** Creates the client. No network call is made. */
  constructor(options: TradeLockerAccountOptions = {}) {
    const key = options.apiKey?.trim() || process.env.MRPC_API_KEY?.trim();
    this.#apiKey = key || 'TRIAL';
    if (!isHeader(this.#apiKey)) throw new TypeError('The API key has characters that cannot be sent.');
    const { target, secure } = endpoint(options.grpcServer?.trim() || TradeLockerAccount.DEFAULT_SERVER);
    this.grpcServer = target;
    this.#secure = secure;
    if (options.id && !GUID.test(options.id)) throw new TypeError('The connection id must be a GUID.');
    this.#givenId = this.#connection = normalId(options.id ?? '');
    this.#callTimeoutMs = duration(options.callTimeoutMs ?? 30000, 'callTimeoutMs');
    this.#streamSilenceMs = duration(options.streamSilenceMs ?? 45000, 'streamSilenceMs');
    this.#channel = new grpc.Channel('dns:' + target, secure ? grpc.credentials.createSsl() : grpc.credentials.createInsecure(), {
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
      this.#clients[name] = new grpcPb[`${name}Client`](target, null, { channelOverride: this.#channel });
    }
  }

  /** The current connection id. Set by `connect`; pass a GUID to the constructor to keep the same id on every run. */
  get id(): string { return this.#connection; }
  /**
   * Every connection this object opened, or may have opened when the answer to `connect` was lost, and did not disconnect, oldest first. Also the id
   * of the constructor as soon as any call was sent with it: it may be open from an earlier run.
   * Each one is billed until it is disconnected: see `disconnectAll`.
   */
  get connectionIds(): readonly string[] {
    return this.#givenUsed && !this.#opened.includes(this.#givenId) ? [...this.#opened, this.#givenId] : [...this.#opened];
  }
  /** True without an own API key: about 15 minutes, 3 connections per sign-in, and the service chooses the connection ids. */
  get isTrial(): boolean { return this.#apiKey === 'TRIAL'; }
  /** The grant of the last sign-in. Keep it to connect again without a new sign-in: `connect(accountId, grantId)`. */
  get grantId(): string { return this.#grant; }
  /** The broker accounts the last sign-in returned. */
  get accounts(): readonly ProviderAccount[] { return this.#providerAccounts; }

  /** @internal */
  get grpcChannel(): grpc.Channel { return this.#channel; }

  /** What printing and JSON show: never the key, the grant or a connection id in full. */
  toJSON(): unknown {
    return { grpcServer: this.grpcServer, trial: this.isTrial, connection: this.#connection ? masked(this.#connection) : 'none', openConnections: this.#opened.length, accounts: this.#providerAccounts.length };
  }
  [Symbol.for('nodejs.util.inspect.custom')](): string { return `TradeLockerAccount ${JSON.stringify(this)}`; }

  // ---------------------------------------------------------------- sign-in

  /** Signs in with the TradeLocker e-mail, password and broker server. The password is sent once and not kept by this class. */
  authenticateWithPassword(email: string, password: string, server: string, options?: CallOptions): Promise<AuthenticationReply> {
    return this.authenticate({ email, password, server }, options);
  }

  /** The raw sign-in call. Fills `grantId` and `accounts`. Not retried. */
  async authenticate(request: AuthenticationRequest, options?: CallOptions): Promise<AuthenticationReply> {
    const reply = await this.once<AuthenticationReply>('Authentication', 'authenticate', encode('AuthenticationRequest', request), 'AuthenticationReply', undefined, options);
    this.#grant = reply.grantId;
    this.#providerAccounts = [...reply.accounts];
    return hide(reply, 'grantId', reply.grantId);
  }

  /**
   * Opens one account of the grant. Fills `id`. Not retried, and it does not close an earlier connection (see `connectionIds`).
   * When the answer is lost the connection may be open and billed: its id stays in `connectionIds`, and the next `connect` to the same account
   * uses the same id again, which is safe. The error's `connectionId` is the id that was tried. A signal only stops the waiting: the call goes on,
   * and `disconnectAll` waits for it and closes what it opened.
   */
  async connect(accountId: string, grantId?: string, options: CallOptions = {}): Promise<ConnectionData> {
    const message = encode('ConnectRequest', { accountId, grantId: grantId ?? this.#grant });
    const tried = normalId(options.connectionId ?? '') || this.#givenId || this.#unclear.get(accountId) || randomUUID();
    if (!GUID.test(tried)) throw new TypeError('The connection id must be a GUID.');
    this.ready(undefined, options.signal);
    // A Connect that was sent is never cancelled: the service could finish it after we had "closed" the id, and it would stay open and billed.
    const call = this.openConnection(accountId, message, tried, options);
    this.#connecting.set(call, { tried, accountId });
    call.then(() => this.#connecting.delete(call), () => this.#connecting.delete(call));
    const data = await this.unlessAborted(call, options.signal, tried);
    if (grantId !== undefined) this.#grant = grantId;
    this.#connection = data.id;
    return data;
  }

  /** The Connect call itself. It does its bookkeeping also when nobody waits for it any more. */
  private async openConnection(accountId: string, message: any, tried: string, options: CallOptions): Promise<ConnectionData> {
    let data: ConnectionData;
    try {
      data = present((await this.once<{ data?: ConnectionData }>('Connection', 'connect', message, 'ConnectionReply', { id: tried, version: -1 }, { timeoutMs: options.timeoutMs })).data);
    } catch (e) {
      if (e instanceof ApiException) {
        e.connectionId ??= tried;
        // A refusal changes nothing: an id that was open before stays open. After anything else the connection may exist.
        if (!e.isRefusal && !e.nothingSent) {
          this.remember(tried);
          this.#unclear.set(accountId, tried);
          const state = this.state(tried);
          state.unclearUntil = Date.now() + UNCLEAR_MS;
          // The id may belong to the new account now: what was started before must not reach it.
          if (state.ended || (state.accountId !== undefined && state.accountId !== accountId)) {
            state.lease++;
            state.symbols++;
            state.accountId = state.createdMs = undefined;
            state.ended = true;
            this.recheckStreams(tried);
          }
        }
      }
      throw e;
    }
    if (this.#unclear.get(accountId) === tried) this.#unclear.delete(accountId);
    this.state(data.id).unclearUntil = undefined;
    this.remember(data.id);
    this.renew(data);
    return hide(data, 'id', data.id);
  }

  /** Stops waiting when the caller aborts; the call goes on. */
  private unlessAborted<T>(call: Promise<T>, signal: AbortSignal | undefined, connectionId: string): Promise<T> {
    if (!signal) return call;
    return new Promise<T>((resolve, reject) => {
      const stop = () => {
        const e = cancelled();
        e.nothingSent = false;
        e.connectionId = connectionId;
        reject(e);
      };
      signal.addEventListener('abort', stop, { once: true });
      const done = () => signal.removeEventListener('abort', stop);
      call.then((v) => { done(); resolve(v); }, (e) => { done(); reject(e); });
    });
  }

  /** Checks the connection named by `id` without opening a new one. */
  async connectByToken(options?: CallOptions): Promise<ConnectionData> {
    const data = present((await this.read<{ data?: ConnectionData }>('Connection', 'connectByToken', encode('Empty', {}), 'ConnectionReply', options)).data);
    this.remember(data.id);
    this.renew(data);
    return hide(data, 'id', data.id);
  }

  /** Repairs the broker link of the connection. Nothing is sent to the market. Not retried. */
  async reconnect(force = false, options: CallOptions = {}): Promise<ReconnectData> {
    const message = encode('ReconnectRequest', force ? { forceReconnection: true } : {});
    const lease = this.lease(options);
    const data = present((await this.once<{ data?: ReconnectData }>('Connection', 'reconnect', message, 'ReconnectReply', lease, options)).data);
    if (GUID.test(lease.id)) this.remember(lease.id);
    return hide(data, 'id', data.id);
  }

  /**
   * Closes a connection (default: the current one) and ends its billing. Open positions and orders stay at the broker. Not retried.
   * It takes at most 10 seconds and cannot be cancelled, so that it also works while your program is being stopped.
   */
  async disconnect(connectionId?: string, options: { timeoutMs?: number } = {}): Promise<void> {
    if (connectionId !== undefined && connectionId !== '' && !isHeader(connectionId)) throw new TypeError('disconnect takes a connection id');
    const id = normalId(connectionId || this.#connection);
    const timeoutMs = duration(options.timeoutMs ?? Math.min(10_000, this.#callTimeoutMs), 'timeoutMs');
    const until = Date.now() + timeoutMs;
    for (;;) {
      try {
        await this.once('Connection', 'disconnect', encode('Empty', {}), 'Empty', { id, version: -1 }, { timeoutMs: Math.max(until - Date.now(), 100) });
        this.forget(id);
        return;
      } catch (e) {
        if (e instanceof ApiException) e.connectionId ??= id;
        if (e instanceof ApiException && e.code === 'TERMINAL_INSTANCE_NOT_FOUND') {
          const unclearUntil = this.state(id).unclearUntil ?? 0;
          if (Date.now() < Math.min(unclearUntil, until)) { await sleep(250); continue; } // the service may still be opening it
          if (Date.now() >= unclearUntil) this.forget(id); // it is already closed
        }
        throw e;
      }
    }
  }

  /**
   * Closes every connection of `connectionIds`, all at the same time, and ends their billing. A connection that is already
   * closed counts as done. It does not throw: it returns the ids that could not be closed. Those may still be open and billed.
   */
  async disconnectAll(options: { timeoutMs?: number } = {}): Promise<string[]> {
    const timeoutMs = duration(options.timeoutMs ?? Math.min(10_000, this.#callTimeoutMs), 'timeoutMs');
    if (this.#connecting.size) {
      const limit = new AbortController(); // a Connect that is just running may open one more connection
      await Promise.race([Promise.allSettled([...this.#connecting.keys()]), sleep(timeoutMs, limit.signal).catch(() => { /* not needed any more */ })]);
      limit.abort();
      for (const { tried: id } of this.#connecting.values()) { // still running: it may open at any moment
        this.remember(id);
        this.state(id).unclearUntil = Date.now() + UNCLEAR_MS;
      }
    }
    const ids = this.connectionIds;
    const results = await Promise.all(ids.map(async (id) => { // all at the same time: a slow one must not use up the time of the others
      try { await this.disconnect(id, { timeoutMs }); return undefined; } catch (e) {
        return e instanceof ApiException && e.code === 'TERMINAL_INSTANCE_NOT_FOUND' && !this.connectionIds.includes(id) ? undefined : id;
      }
    }));
    return results.filter((id): id is string => id !== undefined);
  }

  private remember(id: string): void {
    if (id && !this.#opened.some((x) => same(x, id))) this.#opened.push(id);
  }

  private forget(id: string): void {
    const at = this.#opened.findIndex((x) => same(x, id));
    if (at >= 0) this.#opened.splice(at, 1);
    if (same(id, this.#givenId)) this.#givenUsed = false;
    for (const [account, unclear] of this.#unclear) if (same(unclear, id)) this.#unclear.delete(account);
    const state = this.state(id);
    state.lease++;
    state.symbols++;
    state.accountId = state.createdMs = state.unclearUntil = undefined;
    state.ended = true;
    this.recheckStreams(id);
  }

  /** After a Connect: symbol lists start again; what was started on another account under this id must not go on. */
  private renew(data: ConnectionData): void {
    const state = this.state(data.id);
    state.symbols++;
    if (state.ended || (state.accountId !== undefined && (state.accountId !== data.accountId || state.createdMs !== data.createdMs))) state.lease++;
    state.ended = false;
    state.accountId = data.accountId;
    state.createdMs = data.createdMs;
    this.recheckStreams(data.id);
  }

  private recheckStreams(id: string): void {
    for (const [stream, connectionId] of this.#streams) if (same(connectionId, id)) stream.recheck();
  }

  private state(id: string): ConnectionState {
    const key = normalId(id);
    let state = this.#states.get(key);
    if (!state) this.#states.set(key, state = { lease: 0, symbols: 0 });
    return state;
  }

  /** @internal The connection of this moment, or the one the options name. */
  lease(options?: CallOptions): Lease {
    if (options?.[LEASE]) return options[LEASE];
    if (options?.connectionId !== undefined && !isHeader(options.connectionId)) throw new TypeError('connectionId must be printable text and not empty');
    const id = normalId(options?.connectionId ?? this.#connection);
    return { id, version: this.state(id).lease };
  }

  /** @internal The options with the connection of this moment, for a helper of several steps. */
  pin<T extends CallOptions>(options: T | undefined): T & { connectionId: string } {
    const lease = this.lease(options);
    return { ...(options as T), connectionId: lease.id, [LEASE]: lease };
  }

  /** @internal Changes with every Connect and Disconnect of the connection: a symbol list is valid for one value only. */
  symbolsVersion(lease: Lease): number { return this.state(lease.id).symbols; }

  /** @internal The connections a trade with this request id was sent on. */
  sentOn(operation: string, clientRequestId: string): string[] { return [...this.#sentOn.get(operation + ' ' + clientRequestId) ?? []]; }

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
    const lease = this.lease(options);
    const connectionId = lease.id;
    const command = await this.read<Command>('TradingHelper', 'getCommand', encode('GetCommandRequest', { operation, clientRequestId }), 'Command', { ...options, [LEASE]: lease });
    return hide(command, 'connectionId', connectionId);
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

  /**
   * Live quotes of 1 to 20 symbols. Subscribes again when the service ends the stream; event sequence numbers then start again.
   * When your loop is slow you get the newest quote of every symbol, not old ones.
   */
  onQuotes(symbolIds: readonly string[], options: StreamOptions = {}): EventStream {
    if (!Array.isArray(symbolIds) || symbolIds.length < 1 || symbolIds.length > 20) throw new TypeError('Subscribe to 1 to 20 symbols.');
    return this.stream('OnQuotes', encode('SubscribeRequest', { symbolIds }), options);
  }
  /**
   * Positions and orders. Every event is the full list. It comes on every change and is repeated while nothing changes (about 10 times a second
   * on TradeLocker, about once a second on cTrader). Compare it with the previous list to find changes. When your loop is slow you get the newest list.
   */
  onTrade(options: StreamOptions = {}): EventStream {
    return this.stream('OnTrade', encode('Empty', {}), options);
  }
  /** Account figures, at least once a second. When your loop is slow you get the newest figures. */
  onAccount(options: StreamOptions = {}): EventStream {
    return this.stream('OnAccount', encode('Empty', {}), options);
  }

  /** Closes the network channel and ends running streams quietly. It does not disconnect the account and does not stop billing; call `disconnect` for that. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const stream of [...this.#streams.keys()]) stream.stop();
    this.#channel.close();
  }

  // ---------------------------------------------------------------- plumbing

  private metadata(id: string): grpc.Metadata {
    const metadata = new grpc.Metadata();
    metadata.set('apikey', this.#apiKey);
    if (id) metadata.set('id', id);
    return metadata;
  }

  /** Throws when nothing may be sent any more. */
  private ready(lease: Lease | undefined, signal?: AbortSignal): void {
    if (this.#closed) throw ApiException.notSent('CLIENT_CLOSED', 'close() was called on this account.');
    if (signal?.aborted) throw cancelled();
    if (lease && lease.version >= 0 && this.state(lease.id).lease !== lease.version) {
      const e = ApiException.notSent('CONNECTION_CHANGED', 'the connection was closed or now belongs to another account. Nothing was sent.');
      e.connectionId = lease.id;
      throw e;
    }
  }

  /**
   * While a Connect to another account is running on this id, nobody knows whose id it is. Wait for its end: after a refusal the call goes on, else
   * `ready` refuses it.
   */
  private async settled(lease: Lease | undefined, signal?: AbortSignal): Promise<void> {
    if (!lease || lease.version < 0) return;
    for (;;) {
      const running = [...this.#connecting].find(([, c]) => same(c.tried, lease.id) && this.state(lease.id).accountId !== c.accountId);
      if (!running) return;
      const limit = new AbortController();
      const stop = () => limit.abort();
      signal?.addEventListener('abort', stop, { once: true });
      await Promise.race([running[0].then(() => undefined, () => undefined), sleep(2147483647, limit.signal).catch(() => undefined)]);
      signal?.removeEventListener('abort', stop);
      limit.abort();
      if (signal?.aborted) throw cancelled();
      await undefined; // lets the bookkeeping of the Connect run
    }
  }

  /** Sends one unary call exactly once. */
  private async once<T>(service: string, method: string, request: any, reply: string, lease: Lease | undefined, options: CallOptions = {}): Promise<T> {
    const timeoutMs = options.timeoutMs === undefined ? this.#callTimeoutMs : duration(options.timeoutMs, 'timeoutMs');
    if (this.#connecting.size) await this.settled(lease, options.signal);
    this.ready(lease, options.signal);
    if (service !== 'Connection' || (method !== 'connect' && method !== 'disconnect')) this.noteUsed(lease);
    const message = await new Promise<any>((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      const call = this.#clients[service][method](request, this.metadata(lease?.id ?? ''), { deadline }, (error: any, value: any) => {
        options.signal?.removeEventListener('abort', abort);
        if (error) reject(this.noteGone(lease, ApiException.from(error))); else resolve(value);
      });
      const abort = () => call.cancel();
      options.signal?.addEventListener('abort', abort, { once: true });
    });
    return decode<T>(reply, message);
  }

  /** Up to three tries on UNAVAILABLE, all on the same connection. Only for calls that change nothing. */
  private async read<T>(service: string, method: string, request: any, reply: string, options: CallOptions = {}): Promise<T> {
    const lease = this.lease(options);
    for (let attempt = 1; ; attempt++) {
      try { return await this.once<T>(service, method, request, reply, lease, options); } catch (e) {
        if (!(e instanceof ApiException) || e.statusCode !== grpc.status.UNAVAILABLE || attempt >= 3) throw e;
        await sleep(250 * attempt, options.signal);
      }
    }
  }

  /** A trading call: one send, and an error that says so when the answer is lost. */
  private trade(operation: string, type: string, request: object, options: CallOptions = {}): Promise<Command> {
    const lease = this.lease(options);
    const connectionId = lease.id;
    const given = (request as any)?.clientRequestId;
    const clientRequestId: any = given === undefined || given === null || given === '' ? newRequestId() : given;
    if (typeof clientRequestId !== 'string' || !CLIENT_REQUEST_ID.test(clientRequestId)) throw new TypeError('clientRequestId must be 8 to 100 characters of A-Z a-z 0-9 _ -');
    return tagged(clientRequestId, connectionId, async () => {
      const order = type === 'PlaceOrderRequest' ? request as PlaceOrderRequest : undefined;
      if (order?.type === 'market' && order.price !== undefined && order.price !== null) throw new TypeError('a market order has no price');
      const orderType: OrderType | undefined = order?.type;
      const message = encode(type, { ...request, clientRequestId });
      if (options.timeoutMs !== undefined) duration(options.timeoutMs, 'timeoutMs');
      if (this.#connecting.size) await this.settled(lease, options.signal);
      this.ready(lease, options.signal);
      this.noteSent(operation + ' ' + clientRequestId, connectionId);
      try {
        const command = await this.once<Command>('TradingHelper', operation[0].toLowerCase() + operation.slice(1), message, 'Command', lease, options);
        if (!command.operation && command.state === 'COMMAND_STATE_UNSPECIFIED') throw new ApiException('UNKNOWN', 'The answer was empty.', grpc.status.UNKNOWN);
        return hide({ ...command, ...(orderType ? { orderType } : {}) }, 'connectionId', connectionId);
      } catch (e) {
        if (e instanceof ApiException && (e.isRefusal || e.nothingSent)) throw e;
        throw new TradeOutcomeUnknownError(operation, clientRequestId, connectionId, ApiException.from(e), orderType);
      }
    });
  }

  private noteUsed(lease: Lease | undefined): void {
    if (lease?.id && lease.id === this.#givenId) this.#givenUsed = true;
  }

  /** "Not found" ends the use of the constructor id, but not while an unclear Connect may still be opening it. */
  private noteGone(lease: Lease | undefined, e: ApiException): ApiException {
    if (lease?.id && lease.id === this.#givenId && e.code === 'TERMINAL_INSTANCE_NOT_FOUND' && Date.now() >= (this.state(lease.id).unclearUntil ?? 0)) this.#givenUsed = false;
    return e;
  }

  private noteSent(key: string, connectionId: string): void {
    let ids = this.#sentOn.get(key);
    if (!ids) {
      if (this.#sentOn.size >= 20_000) this.#sentOn.delete(this.#sentOn.keys().next().value!);
      this.#sentOn.set(key, ids = new Set());
    }
    ids.add(connectionId);
  }

  private stream(name: StreamName, request: any, options: StreamOptions): EventStream {
    const lease = this.lease(options);
    const method = name[0].toLowerCase() + name.slice(1);
    const stream = new EventStream({
      name, connectionId: lease.id, silenceMs: this.#streamSilenceMs, signal: options.signal, onReconnect: options.onReconnect,
      open: () => { this.noteUsed(lease); return this.#clients.SubscriptionService[method](request, this.metadata(lease.id)); },
      failed: (e) => { this.noteGone(lease, e); },
      check: () => this.ready(lease),
      settled: () => this.settled(lease),
      ended: (s) => { this.#streams.delete(s); },
    });
    if (this.#closed) stream.stop(); else if (!options.signal?.aborted) this.#streams.set(stream, lease.id);
    return stream;
  }
}

/** Text that can be sent as a header. */
export const isHeader = (text: unknown): text is string => typeof text === 'string' && /^[\x21-\x7e]+$/.test(text);
/** @internal The spelling the service uses for a connection id: lower case with dashes. Other text stays as it is. */
export function normalId(id: string): string {
  if (!GUID.test(id)) return id;
  const x = id.replace(/-/g, '').toLowerCase();
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
const same = (a: string, b: string): boolean => normalId(a) === normalId(b);

/** A new request id: 32 hexadecimal characters. */
export function newRequestId(): string { return randomUUID().replace(/-/g, ''); }

function present<T>(data: T | undefined): T {
  if (data === undefined) throw new ApiException('EMPTY_REPLY', 'EMPTY_REPLY: the service answered without data.', grpc.status.INTERNAL);
  return data;
}
