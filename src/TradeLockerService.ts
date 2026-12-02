// TradeLockerService.ts: layer 2 of 3. Symbol names and plain values instead of raw requests.
//
// Every helper takes the connection id when it starts and uses it for all of its steps.

import * as grpc from '@grpc/grpc-js';
import { onlyKeys, positiveText } from './codec';
import { ApiException, TradeOutcomeUnknownError, tagged } from './errors';
import { LEASE, isHeader, newRequestId } from './TradeLockerAccount';
import type { CallOptions, TradeLockerAccount } from './TradeLockerAccount';
import { cancelled, duration, sleep } from './sleep';
import { CommandState } from './messages';
import type { BarsReply, Command, HistoryReply, Instrument, OrderType, Period, Position, Side } from './messages';

/** An order by symbol name. Quantities and prices are decimal strings; the quantity is in UNITS, not lots. */
export interface OrderRequest {
  /** Symbol name (for example EURUSD) or id. */
  symbol: string;
  side: Side;
  type: OrderType;
  quantity: string;
  /** Required for limit and stop orders. */
  price?: string;
  stopLoss?: string;
  takeProfit?: string;
  /** 8 to 100 characters of A-Z a-z 0-9 _ -. Generated when left out. */
  clientRequestId?: string;
}

/** A command to ask about: a Command, or the operation and request id. */
export interface CommandRef {
  operation: string;
  clientRequestId: string;
  /** The connection the trade was sent on. Default: where this SDK sent it. */
  connectionId?: string;
  /** Set it to `limit` or `stop` for a pending order: such an order stays SUBMITTED while it rests. */
  orderType?: OrderType;
}

export interface WaitOptions {
  signal?: AbortSignal;
  /** How long to ask, in milliseconds. Default 45000. */
  timeoutMs?: number;
}

export interface ResolveOptions extends WaitOptions {
  /** How long "no record" must last before it is believed, in milliseconds. Default 4000. */
  noRecordMs?: number;
}

/** What `marketAndWait` found. */
export interface MarketResult {
  /** The last known state. COMPLETED means "processing finished", not "fully filled". */
  command: Command;
  /** The position the order opened or changed. Its `quantity` is the size of the WHOLE position. Undefined: no position was found. */
  position?: Position;
  /** `new`: the order opened the position. `existing`: it was there before and the order changed it (a netting account). */
  kind?: 'new' | 'existing';
  /** The units this order added to the position. Undefined: cannot tell. Close only these units. */
  filled?: string;
  /** Set when the result or the positions could not be read after the trade. Then a position may be open. */
  positionsError?: unknown;
}

/** A time: milliseconds since 1970 as string or bigint, or a Date. */
export type Time = string | bigint | Date;
const ms = (t: Time): string | bigint => (t instanceof Date ? String(t.getTime()) : t);

interface SymbolList { all: Instrument[]; version: number }

const FINAL: readonly string[] = [CommandState.COMPLETED, CommandState.REJECTED, CommandState.EXPIRED_BEFORE_DISPATCH];

export class TradeLockerService {
  readonly #lists = new Map<string, SymbolList>();

  constructor(readonly account: TradeLockerAccount) {
    if (!account) throw new TypeError('account is required');
  }

  /** @internal The options with the connection of this moment. */
  pin<T extends CallOptions>(options: T | undefined): T & { connectionId: string } { return this.account.pin(options); }

  toJSON(): unknown { return { account: this.account }; }
  [Symbol.for('nodejs.util.inspect.custom')](): string { return `TradeLockerService ${JSON.stringify(this)}`; }

  /** Account balance, or undefined when not available. */
  async balance(options?: CallOptions): Promise<string | undefined> { return (await this.account.accountSummary(options)).balance; }
  /** Account equity, or undefined when not available. */
  async equity(options?: CallOptions): Promise<string | undefined> { return (await this.account.accountSummary(options)).equity; }

  // ---------------------------------------------------------------- symbols

  /**
   * Finds an instrument by name (for example EURUSD) or id. The list is kept per connection. A name in exact case wins, then a name that is
   * unique without regard to case, then an id. Several matches throw SYMBOL_AMBIGUOUS.
   */
  symbol(nameOrId: string, options?: CallOptions): Promise<Instrument> {
    return this.lookup(nameOrId, options, (all) => {
      const exact = all.filter((i) => i.name === nameOrId);
      const lower = String(nameOrId).toLowerCase();
      const named = exact.length ? exact : all.filter((i) => i.name.toLowerCase() === lower);
      const ids = [...new Set(named.map((i) => i.id))];
      if (ids.length > 1) throw new ApiException('SYMBOL_AMBIGUOUS', `SYMBOL_AMBIGUOUS: ${nameOrId} matches the ids ${ids.join(', ')}; use the exact name or symbolById.`, grpc.status.FAILED_PRECONDITION, undefined, true);
      return named[0] ?? all.find((i) => i.id === nameOrId);
    });
  }

  /** Finds an instrument by its id only. */
  symbolById(id: string, options?: CallOptions): Promise<Instrument> {
    return this.lookup(id, options, (all) => all.find((i) => i.id === id));
  }

  private async lookup(what: string, options: CallOptions | undefined, find: (all: Instrument[]) => Instrument | undefined): Promise<Instrument> {
    const pinned = this.pin(options);
    if (typeof what !== 'string' || what.trim() === '') throw new TypeError('the symbol is empty');
    // A list is valid for one Connect only: the same id can later belong to another account with other symbol ids.
    const kept = this.#lists.get(pinned.connectionId);
    let found = kept && kept.version === this.account.symbolsVersion(this.account.lease(pinned)) ? find(kept.all) : undefined;
    if (!found) found = find(await this.loadSymbols(pinned)); // a miss reads the list once (more)
    if (!found) throw new ApiException('SYMBOL_NOT_FOUND', 'SYMBOL_NOT_FOUND: ' + what, grpc.status.NOT_FOUND, undefined, true);
    return found;
  }

  private async loadSymbols(options: CallOptions & { connectionId: string }): Promise<Instrument[]> {
    const version = this.account.symbolsVersion(this.account.lease(options));
    const all = (await this.account.symbols(options)).instruments;
    this.#lists.delete(options.connectionId);
    if (all.length) {
      if (this.#lists.size >= 50) this.#lists.delete(this.#lists.keys().next().value!);
      this.#lists.set(options.connectionId, { all, version });
    }
    return all;
  }

  // ---------------------------------------------------------------- reads

  /** Bid and ask of a symbol. */
  async quote(symbol: string, options?: CallOptions): Promise<{ bid?: string; ask?: string }> {
    const pinned = this.pin(options);
    const q = await this.account.quote((await this.symbol(symbol, pinned)).id, pinned);
    return { bid: q.bid, ask: q.ask };
  }

  /** Open positions, all or of one symbol. */
  async positions(symbol?: string, options?: CallOptions): Promise<Position[]> {
    const pinned = this.pin(options);
    const all = (await this.account.openedOrders(pinned)).positions;
    if (symbol === undefined || symbol === null) return all;
    const { id } = await this.symbol(symbol, pinned);
    return all.filter((p) => p.symbolId === id);
  }

  /** Deals of a range of at most 31 days, up to `limit` (1 to 1000, default 1000). When `hasMore` is true ask again for a smaller range. */
  async history(from: Time, to: Time, limit = 1000, options?: CallOptions): Promise<HistoryReply> {
    return this.account.history({ fromMs: ms(from), toMs: ms(to), limit }, options);
  }

  /** Bars of a range of at most 31 days, up to `limit` (1 to 1000, default 1000). When `hasMore` is true ask again for a smaller range. */
  async bars(symbol: string, period: Period, from: Time, to: Time, limit = 1000, options?: CallOptions): Promise<BarsReply> {
    const pinned = this.pin(options);
    return this.account.bars({ symbolId: (await this.symbol(symbol, pinned)).id, period, fromMs: ms(from), toMs: ms(to), limit }, pinned);
  }

  // ---------------------------------------------------------------- trading

  /** Places an order. `quantity` is in UNITS. Sent exactly once, on the connection of this moment. */
  async order(order: OrderRequest, options?: CallOptions): Promise<Command> {
    const pinned = this.pin(options);
    const clientRequestId = order?.clientRequestId || newRequestId();
    return tagged(clientRequestId, pinned.connectionId, async () => {
      onlyKeys(order, ['symbol', 'side', 'type', 'quantity', 'price', 'stopLoss', 'takeProfit', 'clientRequestId'], 'order');
      const { symbol, side, type, quantity, price, stopLoss, takeProfit } = order;
      if (side !== 'buy' && side !== 'sell') throw new TypeError('side must be buy or sell');
      if (type !== 'market' && type !== 'limit' && type !== 'stop') throw new TypeError('type must be market, limit or stop');
      positiveText(quantity, 'quantity');
      if (type === 'market' && price !== undefined && price !== null) throw new TypeError('a market order has no price');
      if (type !== 'market' && (price === undefined || price === null)) throw new TypeError('price is required for limit and stop orders');
      for (const [name, value] of Object.entries({ price, stopLoss, takeProfit })) if (value !== undefined && value !== null) positiveText(value, name);
      const symbolId = (await this.symbol(symbol, pinned)).id;
      return this.account.orderSend({ symbolId, side, type, quantity, price, stopLoss, takeProfit, clientRequestId }, pinned);
    });
  }

  /**
   * Waits for the result of a trade. It only reads; it never sends a trade. It asks on the connection the trade was sent on, also through short
   * outages, until the state is COMPLETED, REJECTED or EXPIRED_BEFORE_DISPATCH, or until the time is over. Then it returns the last known
   * command, whose state may still be open: that is neither success nor failure. A resting limit or stop order stays SUBMITTED and is
   * returned as soon as its order id is known. When you stop it (signal, `close()`), it throws TradeOutcomeUnknownError with the last known
   * command in `command`. A request id that was used on several connections needs a `connectionId`: else AMBIGUOUS_REQUEST_ID.
   */
  async waitForResult(command: Command | CommandRef, options: WaitOptions = {}): Promise<Command> {
    const ref = this.ref(command);
    const known = 'state' in command ? command : undefined;
    if (known && FINAL.includes(known.state)) { stopped(ref, options.signal, known); return known; }
    const { last, error } = await this.poll(ref, options, undefined, known);
    if (last) return last;
    if (known) return known;
    throw error ?? new ApiException('COMMAND_NOT_KNOWN', 'COMMAND_NOT_KNOWN: the service did not answer in time.', grpc.status.DEADLINE_EXCEEDED);
  }

  /**
   * Asks what became of a trade whose answer was lost, or of a command that is not final. It only reads; it never sends the trade again, and it
   * asks on the connection the trade was sent on. Returns undefined when the service has no record of it there. That alone does not prove that
   * nothing happened: check your positions. When the service cannot be reached in time, or when you stop it, it throws the original
   * TradeOutcomeUnknownError again. When the service refuses the question, it throws a TradeOutcomeUnknownError with that reason as its cause.
   */
  async resolveOutcome(lost: TradeOutcomeUnknownError | Command | CommandRef, options: ResolveOptions = {}): Promise<Command | undefined> {
    const ref = this.ref(lost);
    const noRecordMs = duration(options.noRecordMs ?? 4000, 'noRecordMs');
    const known = 'state' in lost ? lost : undefined;
    if (known && FINAL.includes(known.state)) { stopped(ref, options.signal, known); return known; }
    const { last, noRecord, error } = await this.poll(ref, options, noRecordMs, known, lost instanceof TradeOutcomeUnknownError ? lost : undefined);
    if (last) return last;
    if (noRecord) return undefined;
    if (known) return known;
    throw lost instanceof Error ? lost : error ?? new ApiException('COMMAND_NOT_KNOWN', 'COMMAND_NOT_KNOWN: the service did not answer in time.', grpc.status.DEADLINE_EXCEEDED);
  }

  private ref(given: CommandRef | Command | TradeOutcomeUnknownError): CommandRef & { connectionId: string } {
    if (!given || typeof given.operation !== 'string' || !given.operation || typeof given.clientRequestId !== 'string' || !given.clientRequestId) {
      throw new TypeError('give a Command, a TradeOutcomeUnknownError or { operation, clientRequestId }');
    }
    const { operation, clientRequestId, orderType } = given;
    let connectionId = given.connectionId;
    if (connectionId && !isHeader(connectionId)) throw new TypeError('connectionId must be printable text');
    if (connectionId === undefined) {
      const sent = this.account.sentOn(operation, clientRequestId);
      if (sent.length > 1) {
        throw new ApiException('AMBIGUOUS_REQUEST_ID', `AMBIGUOUS_REQUEST_ID: ${clientRequestId} was used on ${sent.length} connections; give the connectionId.`, grpc.status.FAILED_PRECONDITION, undefined, true);
      }
      connectionId = sent[0] ?? this.account.id;
    }
    return { operation, clientRequestId, connectionId, orderType };
  }

  private async poll(ref: CommandRef & { connectionId: string }, options: WaitOptions, noRecordMs: number | undefined, known?: Command, lost?: TradeOutcomeUnknownError): Promise<{ last?: Command; noRecord?: boolean; error?: unknown }> {
    const { signal } = options;
    const until = Date.now() + duration(options.timeoutMs ?? 45000, 'timeoutMs');
    let last: Command | undefined, error: unknown, missingSince = 0, pause = 250;
    for (;;) {
      const left = until - Date.now();
      try {
        const command = await this.account.getCommand(ref.operation, ref.clientRequestId, {
          signal, [LEASE]: { id: ref.connectionId, version: -1 }, timeoutMs: Math.min(this.account.callTimeoutMs, Math.max(left, 250)),
        });
        last = ref.orderType ? { ...command, orderType: ref.orderType } : command;
        missingSince = 0;
        stopped(ref, signal, last, lost);
        if (FINAL.includes(last.state)) return { last };
        const type = ref.orderType ?? last.confirmedOrder?.type;
        if (last.state === CommandState.SUBMITTED && last.orderId && (type === 'limit' || type === 'stop')) return { last };
      } catch (e) {
        // The caller stopped, or something in this program went wrong: the trade was sent, so its id must not be lost.
        if (!(e instanceof ApiException) || e.nothingSent || signal?.aborted) throw unknown(ref, e, last ?? known, lost);
        if (e.statusCode === grpc.status.NOT_FOUND && e.message === 'Command not found.') {
          // The trade may still be on its way to the service, so one "no record" is not believed at once.
          if (noRecordMs === undefined) throw unknown(ref, e, last ?? known, lost);
          missingSince ||= Date.now();
          if (Date.now() - missingSince >= noRecordMs) return { last, noRecord: true };
        } else {
          missingSince = 0;
          // The QUESTION was refused, not the trade: the outcome stays unknown, with the reason as its cause.
          if (e.isRefusal && e.code !== 'RATE_LIMITED') {
            const refused = new TradeOutcomeUnknownError(ref.operation, ref.clientRequestId, ref.connectionId, e, ref.orderType);
            refused.command = last ?? known ?? lost?.command;
            throw refused;
          }
        }
        error = e;
      }
      if (Date.now() + pause >= until) return { last, noRecord: missingSince > 0 && !last, error };
      try { await sleep(pause, signal); } catch (e) { throw unknown(ref, e, last ?? known, lost); }
      pause = Math.min(pause * 1.5, 2000);
    }
  }

  /**
   * Buys or sells at market, waits for the result and looks for the position: by the position id of the command, else by comparing the positions
   * before and after. No position found means: nothing was filled, or it is not visible yet. On a netting account the order can change an older
   * position: then `kind` is `existing` and `filled` says how many units this order added. Sent exactly once.
   * When the answer is lost it asks what happened; only when that stays unknown it throws TradeOutcomeUnknownError. Stopping it (signal,
   * `close()`) after the order was sent throws TradeOutcomeUnknownError too, with the last known command in `command`.
   */
  async marketAndWait(side: Side, symbol: string, quantity: string, options: CallOptions & { clientRequestId?: string; waitMs?: number } = {}): Promise<MarketResult> {
    const { clientRequestId: given, waitMs, ...call } = options;
    const clientRequestId = given || newRequestId();
    const pinned = this.pin(call);
    const wait = { signal: pinned.signal, timeoutMs: duration(waitMs ?? 45000, 'waitMs') };
    const before = await tagged(clientRequestId, pinned.connectionId, async () => {
      positiveText(quantity, 'quantity');
      return this.positions(symbol, pinned);
    });
    let command: Command | undefined;
    try {
      command = await this.order({ symbol, side, type: 'market', quantity, clientRequestId }, pinned);
    } catch (e) {
      if (!(e instanceof TradeOutcomeUnknownError) || pinned.signal?.aborted) throw e;
      try { command = await this.resolveOutcome(e, wait); } catch { throw e; }
      if (!command) throw e;
    }
    const ref = { operation: 'OrderSend', clientRequestId, connectionId: pinned.connectionId, orderType: 'market' as OrderType };
    try { command = await this.waitForResult(command, wait); } catch (e) { throw unknown(ref, e, command); }
    if (command.state === CommandState.REJECTED || command.state === CommandState.EXPIRED_BEFORE_DISPATCH) return { command };
    const until = Date.now() + 5000;
    for (;;) {
      try {
        const timeoutMs = Math.min(this.account.callTimeoutMs, Math.max(until - Date.now(), 1000));
        const found = changed(command, side, before, await this.positions(symbol, { ...pinned, timeoutMs }));
        stopped(ref, pinned.signal, command);
        if (found) return { command, ...found };
      } catch (e) {
        if (!(e instanceof ApiException) || e.nothingSent || pinned.signal?.aborted) throw unknown(ref, e, command);
        if (Date.now() >= until || e.isRefusal) return { command, positionsError: e };
      }
      if (Date.now() >= until) return { command };
      try { await sleep(500, pinned.signal); } catch (e) { throw unknown(ref, e, command); }
    }
  }
}

/** A helper that has sent a trade was stopped: the stop is never swallowed, and the request id is never lost. */
function unknown(ref: CommandRef & { connectionId: string }, cause: unknown, command?: Command, lost?: TradeOutcomeUnknownError): TradeOutcomeUnknownError {
  const e = lost ?? (cause instanceof TradeOutcomeUnknownError ? cause : new TradeOutcomeUnknownError(ref.operation, ref.clientRequestId, ref.connectionId, ApiException.from(cause), ref.orderType));
  e.command ??= command;
  return e;
}

function stopped(ref: CommandRef & { connectionId: string }, signal: AbortSignal | undefined, command?: Command, lost?: TradeOutcomeUnknownError): void {
  if (signal?.aborted) throw unknown(ref, cancelled(), command, lost);
}

function changed(command: Command, side: Side, before: Position[], after: Position[]): { position: Position; kind: 'new' | 'existing'; filled?: string } | undefined {
  const old = new Map(before.map((p) => [p.id, p]));
  let position: Position | undefined;
  if (command.positionId) position = after.find((p) => p.id === command.positionId);
  else {
    const fresh = after.filter((p) => p.side === side && !old.has(p.id));
    const others = after.filter((p) => old.has(p.id) && (old.get(p.id)!.quantity !== p.quantity || old.get(p.id)!.side !== p.side));
    if (fresh.length + others.length === 1) position = fresh[0] ?? others[0];
  }
  if (!position) return undefined;
  const was = old.get(position.id);
  if (!was) return { position, kind: 'new', ...(position.side === side && position.quantity !== undefined ? { filled: position.quantity } : {}) };
  const filled = position.side === side && was.side === side ? subtract(position.quantity, was.quantity) : undefined;
  return { position, kind: 'existing', ...(filled === undefined ? {} : { filled }) };
}

/** a - b as exact decimal text, or undefined when it is not greater than zero or not known. */
function subtract(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined || b === undefined || !/^\d+(\.\d+)?$/.test(a) || !/^\d+(\.\d+)?$/.test(b)) return undefined;
  const places = Math.max(...[a, b].map((t) => t.split('.')[1]?.length ?? 0));
  const whole = (t: string): bigint => { const [i, f = ''] = t.split('.'); return BigInt(i + f.padEnd(places, '0')); };
  const d = whole(a) - whole(b);
  if (d <= 0n) return undefined;
  const digits = d.toString().padStart(places + 1, '0');
  const text = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}`.replace(/\.?0+$/, '') : digits;
  return text;
}
