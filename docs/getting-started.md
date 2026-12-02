# Getting started

You need Node.js 18 or newer, an API key from [mrpc.pro/my](https://mrpc.pro/my) and a TradeLocker demo account.

!!! warning "Money"
    An open connection is billed until `disconnect`. The first hour is the minimum. Closing your program does not stop it.

```bash
npm install github:MetaRPC/NodeTradeLocker
```

```ts
import { TradeLockerAccount, TradeLockerService } from '@metarpc/nodetradelocker';

const account = new TradeLockerAccount({ apiKey: process.env.MRPC_API_KEY });
try {
  await account.authenticateWithPassword('you@example.com', 'your_password', 'YOUR-SERVER');
  for (const a of account.accounts) console.log(a.accountId, a.accountNumber, a.name, a.live ? 'LIVE' : 'demo');
  await account.connect('the_account_id'); // let the user choose

  const service = new TradeLockerService(account);
  console.log(await service.balance());        // '10000.00' or undefined
  console.log(await service.quote('EURUSD'));  // { bid: '1.10', ask: '1.11' }
} finally {
  const failed = await account.disconnectAll(); // ends the billing; returns the ids that may still be open
  account.close();                              // closes the network channel
}
```

## Values

| Kind | In the SDK |
| :-- | :-- |
| money, price, quantity | decimal string, `'1000.5'` |
| 64-bit integer (times in ms) | string; requests also take `bigint` |
| not available | `undefined`, never zero |
| side | `'buy'` or `'sell'` |
| order type | `'market'`, `'limit'` or `'stop'` |
| period | `M1 M5 M15 M30 H1 H4 D1 W1 MN1` |

Quantities are **units**, not lots.

For calculations use a decimal library such as decimal.js or big.js and pass its text to the SDK.

Next: [Trading safely](trading-safely.md).
