# TradeLockerSugar

```ts
import { TradeLockerAccount, TradeLockerSugar } from '@metarpc/nodetradelocker';

const account = new TradeLockerAccount({ apiKey: process.env.MRPC_API_KEY });
const sugar = new TradeLockerSugar(account); // or a TradeLockerService
```

Quantities are units, as decimal strings.

- `buyMarketAndWait(symbol, units)`, `sellMarketAndWait(symbol, units)`: send, wait and find the position with its real size
- `buyMarket(symbol, units)`, `sellMarket(symbol, units)`: only send
- `buyLimit(symbol, units, price, { stopLoss, takeProfit })`, `sellLimit(...)`
- `buyStop(symbol, units, price, { stopLoss, takeProfit })`, `sellStop(...)`
- `protect(positionId, { stopLoss, takeProfit })`: a value left out is not changed
- `clearProtection(positionId, stopLoss = true, takeProfit = true)`: removes them
- `close(positionId, units)`: closes these units
- `close(positionId)` or `close(positionId, 'all')`: reads the size of the position and closes ALL of it, also units that were there before your order
- `closeAll(symbol?)`: one result per position, see [Trading safely](trading-safely.md)

Every call takes `clientRequestId`, `signal`, `connectionId` and `timeoutMs` in its options (`closeAll` makes its own request ids).
