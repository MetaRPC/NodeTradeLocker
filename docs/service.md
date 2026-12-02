# TradeLockerService

```ts
import { TradeLockerAccount, TradeLockerService } from '@metarpc/nodetradelocker';

const account = new TradeLockerAccount({ apiKey: process.env.MRPC_API_KEY });
const service = new TradeLockerService(account);
```

- `balance()`, `equity()`: decimal string or `undefined`
- `symbol(nameOrId)`: the instrument. Exact name first, then a name that is unique without regard to case, then an id. Several matches: `SYMBOL_AMBIGUOUS`. The list is kept per connection
- `symbolById(id)`
- `quote(symbol)`: `{ bid, ask }`
- `positions(symbol?)`: open positions
- `history(from, to, limit = 1000)`, `bars(symbol, period, from, to, limit = 1000)`: times as `Date`, string or bigint
- `order({ symbol, side, type, quantity, price, stopLoss, takeProfit, clientRequestId })`: sent exactly once
- `marketAndWait(side, symbol, quantity)`: `{ command, position, kind, filled, candidates, olderChanged, note, positionsError }`, see [Trading safely](trading-safely.md)
- `waitForResult(command, { timeoutMs = 45000 })`: asks until the state is final; returns the last known command
- `resolveOutcome(errorOrCommand, { timeoutMs = 45000 })`: what became of a trade whose answer was lost; `undefined` = no record, check your positions

The last two only read. They never send a trade.
