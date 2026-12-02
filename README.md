# NodeTradeLocker SDK: Node.js & TypeScript SDK for the MetaRPC TradeLocker API

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Read accounts, stream prices and trade on TradeLocker from any Node.js app. You talk to the MetaRPC cloud over gRPC, so you run no trading terminal.

> **Demo accounts only for now.** The production service currently accepts TradeLocker demo accounts, not live ones.

> **An open connection costs money until you disconnect it.** The first hour is the minimum. Closing your program, `close()` or a crash does not stop it. Put `disconnect()` in a `finally` block.

## Install

Node.js 18 or newer. Install from GitHub:

```bash
npm install github:MetaRPC/NodeTradeLocker
```

## Quick start

```js
const readline = require('node:readline/promises');
const { TradeLockerAccount } = require('@metarpc/nodetradelocker');

async function main() {
  // Get your API key at https://mrpc.pro/my
  const account = new TradeLockerAccount({ apiKey: 'your_mrpc_api_key' });
  try {
    await account.authenticateWithPassword('you@example.com', 'your_password', 'YOUR-SERVER');

    // Show the accounts and let the user choose one
    if (account.accounts.length === 0) throw new Error('This sign-in has no accounts.');
    account.accounts.forEach((a, i) => console.log(i + 1, a.accountNumber, a.name, a.live ? 'LIVE' : 'demo'));
    const input = readline.createInterface({ input: process.stdin, output: process.stdout });
    const chosen = account.accounts[Number(await input.question('Which account? ')) - 1];
    input.close();
    if (!chosen || chosen.live) throw new Error('Choose a demo account.');
    await account.connect(chosen.accountId);

    const summary = await account.accountSummary();
    console.log(summary.balance, summary.currency);
  } finally {
    for (const id of account.connectionIds) await account.disconnect(id); // ends the billing
    account.close();
  }
}

main().catch((e) => { console.error(e.code ?? e.name, e.message); process.exitCode = 1; });
```

Run the examples from a clone of this repository (run `npm install` first):

| Command | What it does |
| :-- | :-- |
| `node examples/quickstart.js` | balance and a quote |
| `node examples/streaming.js` | live prices for 30 seconds |
| `node examples/trading.js` | opens, protects and closes a small position (demo only) |
| `node examples/lowlevel.js` | calls the generated gRPC client directly |

They read `TRADELOCKER_EMAIL`, `TRADELOCKER_PASSWORD` and `TRADELOCKER_SERVER`.
The API key comes from `MRPC_API_KEY`.

## Trial

Without a key the SDK uses `TRIAL`, and `account.isTrial` is true. A trial lasts about 15 minutes and allows 3 connections per sign-in. The service chooses the connection ids; keep them secret. Never trade unattended on a trial: when it ends you can no longer close positions through the API.

## Three layers

| Class | Use it for |
| :-- | :-- |
| `TradeLockerAccount` | every API call, one method each |
| `TradeLockerService` | symbol names, plain values, waiting for results |
| `TradeLockerSugar` | one-line trading: `buyMarketAndWait`, `protect`, `close`, `closeAll` |

## Good to know

- **Quantities are units, not lots.** One standard lot of EURUSD is 100000 units.
- **Money, prices and quantities are strings**, such as `'1000.5'`. The SDK refuses JavaScript numbers, because they cannot hold every decimal exactly. 64-bit integers are strings too; in requests you can also use `bigint`.
- **A missing value means "not available", never zero.** It is `undefined`.
- **A trading call is sent exactly once.** If its answer is lost you get `TradeOutcomeUnknownError`. Call `resolveOutcome` and check your positions. Do not send the order again blindly.
- **`SUBMITTED` is not the end and `COMPLETED` does not mean "fully filled".** Use `waitForResult` or `buyMarketAndWait` and look at the real size of the position.
- **Every call stays on the connection it started with**, also when you connect another account meanwhile.
- A refused trade is a normal command with `state` `REJECTED` and an `errorCode`. It is not an exception.
- Reads are retried up to twice when the service is briefly unavailable. Streams subscribe again by themselves.
- Errors are `ApiException`. Its `code` holds a stable reason such as `TERMINAL_INSTANCE_NOT_FOUND`.

More in [docs/](docs/index.md).

## Links

- REST console: https://tl.mrpc.pro/apiui
- Portal and API keys: https://mrpc.pro/my

## License

[MIT](LICENSE)
