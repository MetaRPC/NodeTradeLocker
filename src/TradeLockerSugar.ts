// TradeLockerSugar.ts: layer 3 of 3. One-line trading helpers. Quantities are UNITS, not lots.
//
// Every helper takes the connection id when it starts and uses it for all of its steps.

import * as grpc from '@grpc/grpc-js';
import { onlyKeys } from './codec';
import { ApiException, TradeOutcomeUnknownError, tagged } from './errors';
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

/** What became of one position in `closeAll`. */
export interface CloseResult {
  positionId: string;
  /** The id of the close. Use it with `getCommand('PositionClose', clientRequestId)`. */
  clientRequestId: string;
  /** The connection the close belongs to. */
  connectionId: string;
  /** False: nothing was sent for this position, because an earlier close had an unknown outcome. */
  attempted: boolean;
  /** The answer. Check its `state`: REJECTED means that the position is still open. */
  command?: Command;
  /** The error. A TradeOutcomeUnknownError means that the position may or may not be closed. */
  error?: unknown;
}

const CALL = ['signal', 'connectionId', 'timeoutMs'];
const TRADE = [...CALL, 'clientRequestId'];
const PENDING = [...TRADE, 'stopLoss', 'takeProfit'];

export class TradeLockerSugar {
  /** The service below. */
  readonly service: TradeLockerService;

  constructor(serviceOrAccount: TradeLockerService | TradeLockerAccount) {
    this.service = serviceOrAccount instanceof TradeLockerService ? serviceOrAccount : new TradeLockerService(serviceOrAccount);
  }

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

  /** Closes a position, or part of it when `units` is given. Without `units` it first reads the size of the position and then closes all of it. */
  async close(positionId: string, units?: string, options: TradeOptions = {}): Promise<Command> {
    onlyKeys(options, TRADE, 'options');
    const { clientRequestId: given, ...call } = options;
    const pinned = this.service.pin(call);
    const clientRequestId = given || newRequestId();
    if (typeof positionId !== 'string' || positionId.trim() === '') throw new TypeError('the position id is empty');
    return tagged(clientRequestId, pinned.connectionId, async () => {
      let quantity: string | undefined = units;
      if (quantity === undefined || quantity === null) {
        quantity = (await this.service.positions(undefined, pinned)).find((p) => p.id === positionId)?.quantity;
        if (quantity === undefined) throw new ApiException('POSITION_NOT_FOUND', 'POSITION_NOT_FOUND: ' + positionId, grpc.status.NOT_FOUND, undefined, true);
      }
      return this.service.account.positionClose({ positionId, quantity, clientRequestId }, pinned);
    });
  }

  /**
   * Closes every open position (of one symbol when given), one after another, and returns one result per position. It stops sending after an
   * unknown outcome (a lost answer or the state EXECUTION_UNKNOWN); the rest is reported with `attempted: false`. It sends at most one close per
   * position and does not throw once the positions are known: look at `command.state` and `error` of every result.
   */
  async closeAll(symbol?: string, options: CallOptions = {}): Promise<CloseResult[]> {
    onlyKeys(options, CALL, 'options');
    const pinned = this.service.pin(options);
    const results: CloseResult[] = [];
    let unknown = false;
    for (const p of await this.service.positions(symbol, pinned)) {
      const result: CloseResult = { positionId: p.id, clientRequestId: newRequestId(), connectionId: pinned.connectionId, attempted: !unknown && !pinned.signal?.aborted };
      results.push(result);
      if (!result.attempted) continue;
      try {
        result.command = await this.service.account.positionClose({ positionId: p.id, quantity: p.quantity as string, clientRequestId: result.clientRequestId }, pinned);
        unknown = result.command.state === CommandState.EXECUTION_UNKNOWN;
      } catch (e) {
        result.error = e;
        unknown = e instanceof TradeOutcomeUnknownError;
      }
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
