# NodeTradeLocker SDK: Node.js & TypeScript SDK for the MetaRPC TradeLocker API

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Read accounts, stream prices and trade on TradeLocker from any Node.js app. You talk to the MetaRPC cloud over gRPC, so you run no trading terminal.

> **Demo accounts only for now.** The production service currently accepts TradeLocker demo accounts, not live ones.

> **An open connection costs money until you disconnect it.** The first hour is the minimum. Closing your program, `close()` or a crash does not stop it. Call `disconnectAll()` in a `finally` block.

**Before you connect.** [Estimate the cost](https://mrpc.pro/tools/terminal-cost?lang=en&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_en). Select **cTrader / TradeLocker**, set the number of connected accounts and enter zero copiers for an API-only estimate. [Preview the Node.js REST request](https://livecodes.io/?mode=result&config=https://raw.githubusercontent.com/MetaRPC/MetaRPC/0243b5b48ba2d9336d17efe451fc492f5b6d1d2a/request-lab/livecodes.json&htmlAttrs=data-lab%3D%22tl--javascript%22) without credentials. [Check the public TradeLocker REST contract](https://mrpc.pro/openapi/tl.json) or [run the Postman and Bruno checks](https://github.com/MetaRPC/MetaRPC/tree/main/api-clients). The SDK below uses gRPC.

<details>
<summary>Cost calculator in 16 languages</summary>

[English](https://mrpc.pro/tools/terminal-cost?lang=en&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_en) · [Español](https://mrpc.pro/tools/terminal-cost?lang=es&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_es) · [Português](https://mrpc.pro/tools/terminal-cost?lang=pt&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_pt) · [Français](https://mrpc.pro/tools/terminal-cost?lang=fr&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_fr) · [Русский](https://mrpc.pro/tools/terminal-cost?lang=ru&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_ru) · [中文](https://mrpc.pro/tools/terminal-cost?lang=zh&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_zh) · [日本語](https://mrpc.pro/tools/terminal-cost?lang=ja&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_ja) · [한국어](https://mrpc.pro/tools/terminal-cost?lang=ko&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_ko) · [العربية](https://mrpc.pro/tools/terminal-cost?lang=ar&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_ar) · [हिन्दी](https://mrpc.pro/tools/terminal-cost?lang=hi&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_hi) · [Bahasa Indonesia](https://mrpc.pro/tools/terminal-cost?lang=id&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_id) · [Türkçe](https://mrpc.pro/tools/terminal-cost?lang=tr&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_tr) · [Tiếng Việt](https://mrpc.pro/tools/terminal-cost?lang=vi&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_vi) · [ไทย](https://mrpc.pro/tools/terminal-cost?lang=th&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_th) · [বাংলা](https://mrpc.pro/tools/terminal-cost?lang=bn&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_bn) · [اردو](https://mrpc.pro/tools/terminal-cost?lang=ur&utm_source=github&utm_medium=referral&utm_campaign=provider_sdk_setup&utm_content=nodetradelocker_ur)

</details>

## Install

Node.js 18 or newer. In the folder of your project, install from GitHub (you need git):

```bash
npm install github:MetaRPC/NodeTradeLocker
```

## Quick start

```js
const readline = require('node:readline/promises');
const { TradeLockerAccount } = require('@metarpc/nodetradelocker');

async function main() {
  // Without a handler, Ctrl+C ends Node.js at once: `finally` is skipped and the connection stays open and billed.
  const stop = new AbortController();
  const { signal } = stop;
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => stop.abort());
  for (const out of [process.stdout, process.stderr]) out.on('error', () => stop.abort()); // broken output, for example `| head`

  // Get your API key at https://mrpc.pro/my
  const account = new TradeLockerAccount({ apiKey: 'your_mrpc_api_key' });
  try {
    await account.authenticateWithPassword('you@example.com', 'your_password', 'YOUR-SERVER', { signal });

    // Show the accounts and let the user choose one
    if (account.accounts.length === 0) throw new Error('This sign-in has no accounts.');
    account.accounts.forEach((a, i) => console.log(i + 1, a.accountNumber, a.name, a.live ? 'LIVE' : 'demo'));
    const input = readline.createInterface({ input: process.stdin, output: process.stdout });
    input.on('SIGINT', () => stop.abort()); // Ctrl+C while it asks
    const answer = await input.question('Which account? ', { signal }).finally(() => input.close());
    const chosen = account.accounts[Number(answer) - 1];
    if (!chosen || chosen.live) throw new Error('Choose a demo account.');
    await account.connect(chosen.accountId, undefined, { signal });

    const summary = await account.accountSummary({ signal });
    console.log(summary.balance, summary.currency);
  } finally {
    const failed = await account.disconnectAll(); // ends the billing
    if (failed.length) console.error('These connections may still be open and billed:', failed);
    account.close();
  }
}

main().catch((e) => { console.error(e.code ?? e.name, e.message); process.exitCode = 1; });
```

Save the quick start as `quickstart.js` and run `node quickstart.js`.

To run the examples:

```bash
git clone https://github.com/MetaRPC/NodeTradeLocker.git
cd NodeTradeLocker
npm install
node examples/quickstart.js
```

| Command | What it does |
| :-- | :-- |
| `node examples/quickstart.js` | balance and a quote |
| `node examples/streaming.js` | live prices for 30 seconds |
| `node examples/trading.js` | opens, protects and closes a small position (demo only) |
| `node examples/lowlevel.js` | calls the generated gRPC client directly |

They read `TRADELOCKER_EMAIL`, `TRADELOCKER_PASSWORD` and `TRADELOCKER_SERVER`.
The API key comes from `MRPC_API_KEY`.

**Ctrl+C** (and SIGTERM) stops an example at its next step, and it still disconnects. `trading.js` buys nothing when you press it before the buy. After the buy it tries once to close the position. It prints a warning when a position or a connection may still be open. Your own program needs such a handler too: Node.js skips `finally` on Ctrl+C.

**Closing the window** leaves little time: Windows ends the program about 5 seconds later, whatever it does. The examples then print the warnings first, send the close, and disconnect when it is answered or after 2 seconds. When the broker is slow, a position or a connection can stay open. A program that is ended without any signal (Task Manager, `kill -9`, power loss) closes nothing.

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
- **A trading call is sent exactly once.** If its answer is lost, or you stop a helper after it sent a trade, you get `TradeOutcomeUnknownError`. Call `resolveOutcome` and check your positions. Do not send the order again blindly.
- **`SUBMITTED` is not the end and `COMPLETED` does not mean "fully filled".** Use `waitForResult` or `buyMarketAndWait` and look at the real size of the position.
- **Every call stays on the connection it started with**, also when you connect another account meanwhile.
- A refused trade is a normal command with `state` `REJECTED` and an `errorCode`. It is not an exception.
- **Netting accounts:** an order can change a position you already have. `buyMarketAndWait` tells you with `kind` and `filled`. Close only `filled` units. Without `filled` nobody can tell which units are yours.
- Streams give a slow loop the newest state, not old events.
- Reads are retried up to twice when the service is briefly unavailable. Streams subscribe again by themselves.
- Errors are `ApiException`. Its `code` holds a stable reason such as `TERMINAL_INSTANCE_NOT_FOUND`.

More in [docs/](docs/index.md).

## Links

- REST console: https://tl.mrpc.pro/apiui
- Portal and API keys: https://mrpc.pro/my

## License

[MIT](LICENSE)
