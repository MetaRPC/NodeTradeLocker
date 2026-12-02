# Trading safely

The code on this page uses:

```ts
import { TradeLockerAccount, TradeLockerService, TradeLockerSugar, ApiException, TradeOutcomeUnknownError } from '@metarpc/nodetradelocker';

const account = new TradeLockerAccount({ apiKey: process.env.MRPC_API_KEY });
const service = new TradeLockerService(account);
const sugar = new TradeLockerSugar(service);
```

## The whole way

```ts
if ((await service.positions('EURUSD')).length > 0) throw new Error('There is a position already.'); // see "Netting accounts"
const { command, position, kind, filled } = await sugar.buyMarketAndWait('EURUSD', '1000');
if (command.state === 'REJECTED' || command.state === 'EXPIRED_BEFORE_DISPATCH') throw new Error(command.errorCode);
if (!position || !filled || kind !== 'new') throw new Error('It cannot be told which position is yours. One may be open: check your account.');

console.log('got', filled, 'units'); // can be less than you asked for
await service.waitForResult(await sugar.protect(position.id, { stopLoss: '1.05000' }));
await service.waitForResult(await sugar.close(position.id, filled));
```

`buyMarketAndWait` sends the order once, waits for the result and finds the position.

- Only the position id in the command makes a position **yours**. Another trade can open a position of the same size at the same moment.
- Without that id `position` and `filled` are undefined. `candidates` lists the positions that appeared or changed. They can belong to other trades: look, but do not close them blindly.
- `filled` is never more than you ordered. If the numbers say more, somebody else added to the position, and `filled` is undefined.
- `olderChanged` lists positions that were there before and are gone, smaller or turned round. `note` then says: an older position changed, cannot tell what this order did. Do not simply send the order again.

[examples/trading.js](https://github.com/MetaRPC/NodeTradeLocker/blob/main/examples/trading.js) is the complete program.

On TradeLocker the first answer to a trade is `SUBMITTED`, without a position id. Do not use `command.positionId` of that answer. Wait first. You can also give a stop loss with the order itself:

```ts
await service.order({ symbol: 'EURUSD', side: 'buy', type: 'market', quantity: '1000', stopLoss: '1.05000' });
```

## Netting accounts

On a netting account an order does not open a new position when you already have one in this symbol. It changes the old one.

- `kind` is `new` or `existing`. `position.quantity` is the size of the **whole** position.
- `filled` is what this order added. Without `filled` the SDK cannot tell (for example when the order was against the position). Then do not close anything blindly.
- `close(position.id, filled)` closes only those units. `close(position.id)` closes all of it, also units that were there before. `close(position.id, undefined)` is refused, so an unknown `filled` can never close everything.
- A position has one stop loss. `protect` replaces the stop of the older units too.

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
- When the service refuses the question (for example an expired key), you also get `TradeOutcomeUnknownError`, with the reason in `cause`. The question was refused, not the trade.
- Every error of a trading call carries `clientRequestId`.
- To hand an error to another process or a file, use `error.toPlain()` and `ApiException.fromPlain()`. For a command use `commandToPlain(command)`. `resolveOutcome` and `waitForResult` also take the plain object. Plain JSON or a spread of a command leaves out its connection id.
- When one request id was used on several connections, `waitForResult` and `resolveOutcome` need the `connectionId`. Otherwise they throw `AMBIGUOUS_REQUEST_ID`. A `Command` knows its connection.

## Stopping

Pass a `signal` to stop a call. A stop is never swallowed:

- Before anything was sent: `ApiException` with code `CANCELLED` and `nothingSent` true.
- After a trade was sent: `TradeOutcomeUnknownError`. `command` is the last known command. For `closeAll`, the error names the newest close without a final answer, and `results` holds every result so far. Check each of them: more than one can be open.

So a loop "trade, wait, trade" ends at the stop and sends nothing more. `account.close()` while a helper runs does the same.

```ts
const stop = new AbortController();
try { await sugar.closeAll(undefined, { signal: stop.signal }); } catch (e) {
  if (e instanceof ApiException) console.log(e.results);
}
```

## Request ids

Each trade has a `clientRequestId` of 8 to 100 characters (`A-Z a-z 0-9 _ -`). The SDK makes one when you give none. Use your own when you want to find the command after a crash. The same id protects you only on the same connection.

## More than one account

A call, a helper and a stream use the connection that was current when they started. Connecting another account never moves them. Pass `{ connectionId }` to use another connection for one call.

## Close everything

`closeAll()` sends at most one close per position and returns one result per position: `positionId`, `clientRequestId`, `attempted`, `command` or `error`. After an unknown outcome it stops; the rest has `attempted: false`. It throws only when you stop it.

```ts
for (const r of await sugar.closeAll()) console.log(r.positionId, r.attempted ? r.command?.state ?? r.error : 'not attempted');
```

## Checks before sending

The SDK refuses a request before anything is sent when a quantity or price is not a decimal string, a field name is unknown (for example `stoploss`), a price or quantity is not greater than zero, a market order has a price, a symbol name fits several symbols, or a required id is missing.
