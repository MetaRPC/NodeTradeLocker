// TradeLockerSugar.ts: layer 3 of 3. One-line trading helpers. Quantities are UNITS, not lots.
//
// Every helper takes the connection id when it starts and uses it for all of its steps.

import * as grpc from '@grpc/grpc-js';
import { onlyKeys } from './codec';
import { ApiException, TradeOutcomeUnknownError, hide, tagged } from './errors';
import type { CloseResult } from './errors';
import { cancelled } from './sleep';
import { TradeLockerAccount, newRequestId } from './TradeLockerAccount';
import type { CallOptions } from './TradeLockerAccount';
import { TradeLockerService } from './TradeLockerService';
import type { MarketResult } from './TradeLockerService';
import { CommandState } from './messages';
import type { Command, ModifyPositionRequest, OrderType, Side } from './messages';

export interface TradeOptions extends CallOptions {
  /** 8 to 100 characters of A-Z a-z 0-9 _ -. Generated when left out. */
  clientRequestId?: string;
}

export interface PendingOptions extends TradeOptions {
  stopLoss?: string;
  takeProfit?: string;
}

export interface MarketWaitOptions extends TradeOptions {
  /** How long to wait for the result, in milliseconds. Default 45000. */
  waitMs?: number;
}

/** A close without a final answer: its answer was lost, or its state can still change. */
const isOpen = (r: CloseResult): boolean => r.error instanceof TradeOutcomeUnknownError || (r.command !== undefined
  && r.command.state !== CommandState.COMPLETED && r.command.state !== CommandState.REJECTED && r.command.state !== CommandState.EXPIRED_BEFORE_DISPATCH);

const CALL = ['signal', 'connectionId', 'timeoutMs'];
const TRADE = [...CALL, 'clientRequestId'];
const PENDING = [...TRADE, 'stopLoss', 'takeProfit'];

export class TradeLockerSugar {
  /** The service below. */
  readonly service: TradeLockerService;

  constructor(serviceOrAccount: TradeLockerService | TradeLockerAccount) {
    this.service = serviceOrAccount instanceof TradeLockerService ? serviceOrAccount : new TradeLockerService(serviceOrAccount);
  }

  toJSON(): unknown { return { service: this.service }; }
  [Symbol.for('nodejs.util.inspect.custom')](): string { return `TradeLockerSugar ${JSON.stringify(this)}`; }

  /** Buys at market. */
  async buyMarket(symbol: string, units: string, options: TradeOptions = {}): Promise<Command> { return this.market('buy', symbol, units, options); }
  /** Sells at market. */
  async sellMarket(symbol: string, units: string, options: TradeOptions = {}): Promise<Command> { return this.market('sell', symbol, units, options); }
  /** Buys at market, waits for the result and finds the position with its real size (see `MarketResult`). */
  async buyMarketAndWait(symbol: string, units: string, options: MarketWaitOptions = {}): Promise<MarketResult> {
    onlyKeys(options, [...TRADE, 'waitMs'], 'options');
    return this.service.marketAndWait('buy', symbol, units, options);
  }
  /** Sells at market, waits for the result and finds the position with its real size (see `MarketResult`). */
  async sellMarketAndWait(symbol: string, units: string, options: MarketWaitOptions = {}): Promise<MarketResult> {
    onlyKeys(options, [...TRADE, 'waitMs'], 'options');
    return this.service.marketAndWait('sell', symbol, units, options);
  }
  /** Places a buy limit. */
  async buyLimit(symbol: string, units: string, price: string, options: PendingOptions = {}): Promise<Command> { return this.pending('buy', 'limit', symbol, units, price, options); }
  /** Places a sell limit. */
  async sellLimit(symbol: string, units: string, price: string, options: PendingOptions = {}): Promise<Command> { return this.pending('sell', 'limit', symbol, units, price, options); }
  /** Places a buy stop. */
  async buyStop(symbol: string, units: string, price: string, options: PendingOptions = {}): Promise<Command> { return this.pending('buy', 'stop', symbol, units, price, options); }
  /** Places a sell stop. */
  async sellStop(symbol: string, units: string, price: string, options: PendingOptions = {}): Promise<Command> { return this.pending('sell', 'stop', symbol, units, price, options); }

  /** Sets the stop loss and/or take profit of a position. A value left out is not changed. */
  async protect(positionId: string, options: PendingOptions): Promise<Command> {
    onlyKeys(options, PENDING, 'options');
    const { stopLoss, takeProfit, clientRequestId, ...call } = options;
    const request: ModifyPositionRequest = { positionId, clientRequestId };
    if (stopLoss !== undefined && stopLoss !== null) request.stopLoss = { value: stopLoss };
    if (takeProfit !== undefined && takeProfit !== null) request.takeProfit = { value: takeProfit };
    if (!request.stopLoss && !request.takeProfit) throw new TypeError('protect needs a stopLoss, a takeProfit or both');
    return this.service.account.positionModify(request, call);
  }

  /** Removes the stop loss and the take profit of a position, or only one of them: `clearProtection(id, true, false)` removes the stop loss. */
  async clearProtection(positionId: string, stopLoss = true, takeProfit = true, options: TradeOptions = {}): Promise<Command> {
    onlyKeys(options, TRADE, 'options');
    if (typeof stopLoss !== 'boolean' || typeof takeProfit !== 'boolean') throw new TypeError('stopLoss and takeProfit must be true or false');
    if (!stopLoss && !takeProfit) throw new TypeError('nothing to clear');
    const { clientRequestId, ...call } = options;
    const request: ModifyPositionRequest = { positionId, clientRequestId };
    if (stopLoss) request.stopLoss = { clear: true };
    if (takeProfit) request.takeProfit = { clear: true };
    return this.service.account.positionModify(request, call);
  }

  /**
   * Closes a position, or part of it when `units` is given. `close(id)` (or `close(id, 'all')`) first reads the size of the position and then closes
   * ALL of it, on a netting account also units that were there before your order. An undefined `units` is refused, so that an unknown size can
   * never mean "everything".
   */
  async close(positionId: string, units: string | 'all' = 'all', options: TradeOptions = {}): Promise<Command> {
    if (arguments.length > 1 && (arguments[1] === undefined || arguments[1] === null)) throw new TypeError("units is not known. To close all of the position use close(id) or close(id, 'all').");
    onlyKeys(options, TRADE, 'options');
    const { clientRequestId: given, ...call } = options;
    const pinned = this.service.pin(call);
    const clientRequestId = given || newRequestId();
    if (typeof positionId !== 'string' || positionId.trim() === '') throw new TypeError('the position id is empty');
    return tagged(clientRequestId, pinned.connectionId, async () => {
      let quantity: string | undefined = units;
      if (quantity === 'all') {
        quantity = (await this.service.positions(undefined, pinned)).find((p) => p.id === positionId)?.quantity;
        if (quantity === undefined) throw new ApiException('POSITION_NOT_FOUND', 'POSITION_NOT_FOUND: ' + positionId, grpc.status.NOT_FOUND, undefined, true);
      }
      return this.service.account.positionClose({ positionId, quantity, clientRequestId }, pinned);
    });
  }

  /**
   * Closes every open position (of one symbol when given), one after another, and returns one result per position. It sends at most one close per
   * position. It stops sending after an unknown outcome (a lost answer or the state EXECUTION_UNKNOWN); the rest is reported with
   * `attempted: false`. Look at `command.state` and `error` of every result: an error does not throw.
   * Only when you stop it (signal, `close()` of the account) it throws, with the results so far in `results` of the error: TradeOutcomeUnknownError
   * when a close was sent (it names the newest close without a final answer), else an ApiException.
   */
  async closeAll(symbol?: string, options: CallOptions = {}): Promise<CloseResult[]> {
    onlyKeys(options, CALL, 'options');
    const pinned = this.service.pin(options);
    const { connectionId, signal } = pinned;
    const positions = await this.service.positions(symbol, pinned);
    const results: CloseResult[] = positions.map((p) => hide({ positionId: p.id, clientRequestId: newRequestId(), connectionId, attempted: false }, 'connectionId', connectionId));
    let stop: ApiException | undefined;
    for (const [i, result] of results.entries()) {
      if (signal?.aborted) { stop = cancelled(); break; }
      try {
        result.attempted = true;
        result.command = await this.service.account.positionClose({ positionId: result.positionId, quantity: positions[i].quantity as string, clientRequestId: result.clientRequestId }, pinned);
        if (result.command.state === CommandState.EXECUTION_UNKNOWN) break;
      } catch (e) {
        result.error = e;
        if (e instanceof TradeOutcomeUnknownError) break;
        if (!(e instanceof ApiException) || e.nothingSent) result.attempted = false;
        if (e instanceof ApiException && e.nothingSent) { stop = e; break; } // closed, cancelled, or the connection changed: the rest would end the same way
      }
    }
    if (signal?.aborted) stop ??= cancelled();
    if (stop) {
      // The error names the close whose outcome is open: the newest one without a final answer. It need not be the last one that was sent.
      const sent = results.filter((r) => r.attempted);
      const last = sent.filter(isOpen).pop() ?? sent.pop();
      const e = last ? (last.error instanceof TradeOutcomeUnknownError ? last.error : new TradeOutcomeUnknownError('PositionClose', last.clientRequestId, connectionId, stop)) : stop;
      e.command ??= last?.command;
      e.results = results;
      throw e;
    }
    return results;
  }

  private market(side: Side, symbol: string, quantity: string, options: TradeOptions): Promise<Command> {
    onlyKeys(options, TRADE, 'options');
    const { clientRequestId, ...call } = options;
    return this.service.order({ symbol, side, type: 'market', quantity, clientRequestId }, call);
  }

  private pending(side: Side, type: OrderType, symbol: string, quantity: string, price: string, options: PendingOptions): Promise<Command> {
    onlyKeys(options, PENDING, 'options');
    const { stopLoss, takeProfit, clientRequestId, ...call } = options;
    return this.service.order({ symbol, side, type, quantity, price, stopLoss, takeProfit, clientRequestId }, call);
  }
}
