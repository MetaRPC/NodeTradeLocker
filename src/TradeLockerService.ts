// TradeLockerService.ts: layer 2 of 3. Symbol names and plain values instead of raw requests.
//
// Every helper takes the connection id when it starts and uses it for all of its steps.

import * as grpc from '@grpc/grpc-js';
import { onlyKeys, positiveText } from './codec';
import { ApiException, TradeOutcomeUnknownError, tagged } from './errors';
import { newRequestId } from './TradeLockerAccount';
import type { CallOptions, TradeLockerAccount } from './TradeLockerAccount';
import { sleep } from './sleep';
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
  /** The connection the trade was sent on. Default: the current connection. */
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
  /** The position that was opened (or added to), with its real size in `quantity`. Undefined: no position was found. */
  position?: Position;
  /** Set when the result or the positions could not be read after the trade. Then a position may be open. */
  positionsError?: unknown;
}

/** A time: milliseconds since 1970 as string or bigint, or a Date. */
export type Time = string | bigint | Date;
const ms = (t: Time): string | bigint => (t instanceof Date ? String(t.getTime()) : t);

interface SymbolList { all: Instrument[] }

const FINAL: readonly string[] = [CommandState.COMPLETED, CommandState.REJECTED, CommandState.EXPIRED_BEFORE_DISPATCH];

export class TradeLockerService {
  private readonly lists = new Map<string, SymbolList>();

  constructor(readonly account: TradeLockerAccount) {
    if (!account) throw new TypeError('account is required');
  }

  /** The options with the connection id of this moment. */
  pin<T extends CallOptions>(options: T | undefined): T & { connectionId: string } {
    return { ...(options as T), connectionId: options?.connectionId ?? this.account.id };
  }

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
    const kept = this.lists.get(pinned.connectionId);
    let found = kept && find(kept.all);
    if (!found) found = find(await this.loadSymbols(pinned)); // a miss reads the list once (more)
    if (!found) throw new ApiException('SYMBOL_NOT_FOUND', 'SYMBOL_NOT_FOUND: ' + what, grpc.status.NOT_FOUND, undefined, true);
    return found;
  }

  private async loadSymbols(options: CallOptions & { connectionId: string }): Promise<Instrument[]> {
    const all = (await this.account.symbols(options)).instruments;
    this.lists.delete(options.connectionId);
    if (all.length) {
      if (this.lists.size >= 50) this.lists.delete(this.lists.keys().next().value!);
      this.lists.set(options.connectionId, { all });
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
   * returned as soon as its order id is known.
   */
  async waitForResult(command: Command | CommandRef, options: WaitOptions = {}): Promise<Command> {
    const ref = this.ref(command);
    const known = 'state' in command ? command : undefined;
    if (known && FINAL.includes(known.state)) return known;
    const { last, error } = await this.poll(ref, options, undefined);
    if (last) return last;
    if (known) return known;
    throw error ?? new ApiException('COMMAND_NOT_KNOWN', 'COMMAND_NOT_KNOWN: the service did not answer in time.', grpc.status.DEADLINE_EXCEEDED);
  }

  /**
   * Asks what became of a trade whose answer was lost, or of a command that is not final. It only reads; it never sends the trade again, and it
   * asks on the connection the trade was sent on. Returns undefined when the service has no record of it there. That alone does not prove that
   * nothing happened: check your positions. When the service cannot be reached in time it throws the original TradeOutcomeUnknownError again.
   */
  async resolveOutcome(lost: TradeOutcomeUnknownError | Command | CommandRef, options: ResolveOptions = {}): Promise<Command | undefined> {
    const ref = this.ref(lost);
    const known = 'state' in lost ? lost : undefined;
    if (known && FINAL.includes(known.state)) return known;
    const { last, noRecord, error } = await this.poll(ref, options, options.noRecordMs ?? 4000);
    if (last) return last;
    if (noRecord) return undefined;
    if (known) return known;
    throw lost instanceof Error ? lost : error ?? new ApiException('COMMAND_NOT_KNOWN', 'COMMAND_NOT_KNOWN: the service did not answer in time.', grpc.status.DEADLINE_EXCEEDED);
  }

  private ref(given: CommandRef | Command | TradeOutcomeUnknownError): CommandRef & { connectionId: string } {
    if (!given || typeof given.operation !== 'string' || !given.operation || typeof given.clientRequestId !== 'string' || !given.clientRequestId) {
      throw new TypeError('give a Command, a TradeOutcomeUnknownError or { operation, clientRequestId }');
    }
    return { operation: given.operation, clientRequestId: given.clientRequestId, connectionId: given.connectionId ?? this.account.id, orderType: given.orderType };
  }

  private async poll(ref: CommandRef & { connectionId: string }, options: WaitOptions, noRecordMs: number | undefined): Promise<{ last?: Command; noRecord?: boolean; error?: unknown }> {
    const { signal, timeoutMs = 45000 } = options;
    const until = Date.now() + timeoutMs;
    let last: Command | undefined, error: unknown, missingSince = 0, pause = 250;
    for (;;) {
      const left = until - Date.now();
      try {
        const command = await this.account.getCommand(ref.operation, ref.clientRequestId, {
          signal, connectionId: ref.connectionId, timeoutMs: Math.min(this.account.callTimeoutMs, Math.max(left, 250)),
        });
        last = ref.orderType ? { ...command, orderType: ref.orderType } : command;
        missingSince = 0;
        if (FINAL.includes(last.state)) return { last };
        const type = ref.orderType ?? last.confirmedOrder?.type;
        if (last.state === CommandState.SUBMITTED && last.orderId && (type === 'limit' || type === 'stop')) return { last };
      } catch (e) {
        if (!(e instanceof ApiException) || signal?.aborted) throw e;
        if (e.statusCode === grpc.status.NOT_FOUND && e.message === 'Command not found.') {
          // The trade may still be on its way to the service, so one "no record" is not believed at once.
          if (noRecordMs === undefined) throw e;
          missingSince ||= Date.now();
          if (Date.now() - missingSince >= noRecordMs) return { last, noRecord: true };
        } else {
          missingSince = 0;
          if (e.isRefusal && e.code !== 'RATE_LIMITED') throw e;
        }
        error = e;
      }
      if (Date.now() + pause >= until) return { last, noRecord: missingSince > 0 && !last, error };
      await sleep(pause, signal);
      pause = Math.min(pause * 1.5, 2000);
    }
  }

  /**
   * Buys or sells at market, waits for the result and looks for the position: by the position id of the command, else by comparing the positions
   * before and after. No position found means: nothing was filled, or it is not visible yet. Sent exactly once.
   * When the answer is lost it asks what happened; only when that stays unknown it throws TradeOutcomeUnknownError.
   */
  async marketAndWait(side: Side, symbol: string, quantity: string, options: CallOptions & { clientRequestId?: string; waitMs?: number } = {}): Promise<MarketResult> {
    const { clientRequestId: given, waitMs = 45000, ...call } = options;
    const clientRequestId = given || newRequestId();
    const pinned = this.pin(call);
    const wait = { signal: pinned.signal, timeoutMs: waitMs };
    positiveText(quantity, 'quantity');
    const before = await tagged(clientRequestId, pinned.connectionId, async () => this.positions(symbol, pinned));
    let command: Command | undefined;
    try {
      command = await this.order({ symbol, side, type: 'market', quantity, clientRequestId }, pinned);
    } catch (e) {
      if (!(e instanceof TradeOutcomeUnknownError)) throw e;
      try { command = await this.resolveOutcome(e, wait); } catch { throw e; }
      if (!command) throw e;
    }
    try { command = await this.waitForResult(command, wait); } catch (e) { return { command, positionsError: e }; }
    if (command.state === CommandState.REJECTED || command.state === CommandState.EXPIRED_BEFORE_DISPATCH) return { command };
    const until = Date.now() + 5000;
    for (;;) {
      try {
        const position = opened(command, side, before, await this.positions(symbol, pinned));
        if (position) return { command, position };
      } catch (e) {
        if (Date.now() >= until || pinned.signal?.aborted || (e instanceof ApiException && e.isRefusal)) return { command, positionsError: e };
      }
      if (Date.now() >= until) return { command };
      try { await sleep(500, pinned.signal); } catch (e) { return { command, positionsError: e }; }
    }
  }
}

function opened(command: Command, side: Side, before: Position[], after: Position[]): Position | undefined {
  if (command.positionId) return after.find((p) => p.id === command.positionId);
  const old = new Map(before.map((p) => [p.id, p.quantity]));
  const mine = after.filter((p) => p.side === side);
  const fresh = mine.filter((p) => !old.has(p.id));
  if (fresh.length) return fresh.length === 1 ? fresh[0] : undefined;
  const grown = mine.filter((p) => old.get(p.id) !== p.quantity);
  return grown.length === 1 ? grown[0] : undefined;
}
