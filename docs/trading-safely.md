# Trading safely

## The whole way

```ts
const { command, position } = await sugar.buyMarketAndWait('EURUSD', '1000');
if (command.state === 'REJECTED' || command.state === 'EXPIRED_BEFORE_DISPATCH') throw new Error(command.errorCode);
if (!position) throw new Error('No position found. One may still be open: check your account.');

console.log('got', position.quantity, 'units'); // can be less than you asked for
await service.waitForResult(await sugar.protect(position.id, { stopLoss: '1.05000' }));
await service.waitForResult(await sugar.close(position.id));
```

`buyMarketAndWait` sends the order once, waits for the result and finds the position. [examples/trading.js](https://github.com/MetaRPC/NodeTradeLocker/blob/main/examples/trading.js) is the complete program.

On TradeLocker the first answer to a trade is `SUBMITTED`, without a position id. Do not use `command.positionId` of that answer. Wait first. You can also give a stop loss with the order itself:

```ts
await service.order({ symbol: 'EURUSD', side: 'buy', type: 'market', quantity: '1000', stopLoss: '1.05000' });
```

## What each state means

| State | Meaning | What to do |
| :-- | :-- | :-- |
| `ACCEPTED`, `DISPATCHING` | on its way | `waitForResult` |
| `SUBMITTED` | sent to the broker, result not known yet. A resting limit or stop order stays here | `waitForResult` |
| `COMPLETED` | the broker has finished with it. **It does not mean "fully filled"**: an order can be partly filled or cancelled | look at the position |
| `REJECTED` | refused, see `errorCode` | nothing was done |
| `EXPIRED_BEFORE_DISPATCH` | never sent to the broker | nothing was done |
| `EXECUTION_UNKNOWN` | neither success nor failure | `waitForResult`, then check positions and orders |
| `UNRECOGNIZED_<n>` | newer than this SDK | treat it as unknown |

`waitForResult(command)` asks for up to 45 seconds and returns the last known command. It never sends anything. When the time is over the state can still be open.


## A trade is sent exactly once

`orderSend`, `orderCancel`, `orderModify`, `positionClose` and `positionModify` are never sent a second time, not even when the network fails. The automatic retries of the gRPC library are switched off.

When the answer is lost you get `TradeOutcomeUnknownError`. The trade may or may not have happened.

```ts
try {
  await sugar.buyMarket('EURUSD', '1000');
} catch (e) {
  if (!(e instanceof TradeOutcomeUnknownError)) throw e;
  const command = await service.resolveOutcome(e); // only reads, never sends again
  console.log(command?.state ?? 'no record, check your positions');
}
```

!!! danger
    Do not simply repeat the call. First find out what happened.

- The error keeps `operation`, `clientRequestId` and `connectionId`. `resolveOutcome` asks on that connection, also after you connected again.
- `undefined` means: the service has no record of the trade on that connection. That alone does not prove that nothing happened. Check your positions.
- When the service cannot be reached for 45 seconds it throws the same `TradeOutcomeUnknownError` again. Try later.
- Every error of a trading call carries `clientRequestId`.

## Request ids

Each trade has a `clientRequestId` of 8 to 100 characters (`A-Z a-z 0-9 _ -`). The SDK makes one when you give none. Use your own when you want to find the command after a crash. The same id protects you only on the same connection.

## More than one account

A call, a helper and a stream use the connection that was current when they started. Connecting another account never moves them. Pass `{ connectionId }` to use another connection for one call.

## Close everything

`closeAll()` sends at most one close per position and returns one result per position: `positionId`, `clientRequestId`, `attempted`, `command` or `error`. After an unknown outcome it stops; the rest has `attempted: false`.

```ts
for (const r of await sugar.closeAll()) console.log(r.positionId, r.attempted ? r.command?.state ?? r.error : 'not attempted');
```

## Checks before sending

The SDK refuses a request before anything is sent when a quantity or price is not a decimal string, a field name is unknown (for example `stoploss`), a price or quantity is not greater than zero, a market order has a price, a symbol name fits several symbols, or a required id is missing.
