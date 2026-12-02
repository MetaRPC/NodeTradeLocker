# Sign-in, connections and billing

!!! warning "Money"
    An open connection is billed until `disconnect`. The first hour is the minimum. Closing your program or calling `close()` does not stop it.

The code on this page uses:

```ts
import { TradeLockerAccount } from '@metarpc/nodetradelocker';

const account = new TradeLockerAccount({ apiKey: process.env.MRPC_API_KEY });
```

## API key

The SDK uses the `apiKey` option, else the environment variable `MRPC_API_KEY`, else `TRIAL`. A blank key is never sent.

## Trial

Without a key `account.isTrial` is true.

- A trial lasts about 15 minutes. Calls then fail with `TRIAL_EXPIRED`.
- It allows 3 connections per sign-in and a limited number of starts.
- The service chooses the connection id. An `id` you give is ignored.
- Everybody who knows the id can use the connection. Keep it secret.
- Never trade unattended: after the end you cannot close positions through the API.

## E-mail and password

```ts
await account.authenticateWithPassword('you@example.com', 'your_password', 'YOUR-SERVER');
```

The password is sent once and not kept by the SDK.

## Choose the account

```ts
for (const a of account.accounts) console.log(a.accountNumber, a.name, a.live ? 'LIVE' : 'demo');
const chosen = account.accounts.find((a) => !a.live); // better: let the user choose; the list can be empty
if (!chosen) throw new Error('no demo account');
await account.connect(chosen.accountId);
```

## Grants and connections

- A sign-in gives a grant. The account object keeps it in `grantId`. With it you can connect again without a new sign-in: `connect(accountId, grantId)`.
- `connect` opens one account and sets `id`. The SDK makes a new GUID for every `connect`. Give your own `id` to the constructor to use the same connection on every run. The SDK writes every id in lower case with dashes, as the service does. Then `connectByToken()` checks it without a new sign-in.
- **Connecting again does not close the earlier connection.** `connectionIds` lists every connection that is or may be open. `disconnect(connectionId)` closes one, `disconnectAll()` closes all.
- `disconnectAll()` also closes the `id` you gave to the constructor, as soon as any call or stream was sent with it. It may be open from an earlier run. It returns the ids that could not be closed. They may still be open and billed. A connection that is already closed counts as done.
- When the answer to `connect` is lost the connection may exist. Its id stays in `connectionIds`, and the next `connect` to the same account uses it again, which is safe. The error's `connectionId` is that id.
- A signal on `connect` only stops the waiting. The call itself is never cancelled, because the service could finish it after your disconnect. `disconnectAll` waits for it and closes what it opened.
- After an unclear `connect`, "not found" is believed only after 5 seconds, because the service may still be opening the connection. So `disconnectAll` can take a moment.
- `disconnect` and `disconnectAll` take at most 10 seconds per connection and no signal, so they also work while your program is being stopped.
- Do not use one connection id for two accounts at the same time. After `disconnect` you may. What was started before then ends with `CONNECTION_CHANGED`. While a `connect` to another account runs on an id, other calls on that id wait for it.
- `reconnect()` repairs the broker link. `disconnect()` closes the connection. Positions and orders stay at the broker.
- Sign-in, `connect`, `reconnect` and `disconnect` are not retried.

```ts
try {
  await account.connect('the_account_id');
  // ...
} finally {
  const failed = await account.disconnectAll();
  if (failed.length) console.error('May still be open and billed:', failed);
  account.close();
}
```

## Ctrl+C

Node.js ends at once on Ctrl+C and skips `finally`. Add a handler, pass its signal to your calls, and let `finally` disconnect:

```ts
const stop = new AbortController();
for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => stop.abort());
for (const out of [process.stdout, process.stderr]) out.on('error', () => stop.abort()); // broken output, for example `| head`
```

An error that nobody catches (also in a callback or a promise) ends Node.js without disconnecting. Catch errors in your own code.

[examples/connection.js](https://github.com/MetaRPC/NodeTradeLocker/blob/main/examples/connection.js) shows the whole pattern.

## A closed window

When the window is closed, Node.js gets SIGHUP. Windows then ends the program about 5 seconds later, whatever it does. Print your warnings first, then send your close, and disconnect when it is answered or after 2 seconds (`disconnectAll({ timeoutMs: 1800 })`). Do not disconnect before the close is answered: a close that still waits behind another trade is then refused. A slow broker can be too slow. A program that is ended without any signal closes nothing.

## Logs

| Object | `console.log`, `util.inspect`, `JSON.stringify`, pino, winston, serialize-error |
| :-- | :-- |
| account, service, sugar, stream, browser sign-in | never show the API key, the grant, the sign-in state or a full connection id |
| errors | never show a full connection id |
| `Command`, `CloseResult`, replies of `connect`, `connectByToken` and `reconnect` | do not show the connection id; the property is there when you ask for it |
| reply of a sign-in | does not show the grant; the property is there when you ask for it |

**Not hidden**, because they are plain objects you make or ask for:

- the options and requests you write yourself: `{ apiKey }`, `{ email, password, server }`, `{ accessToken }`
- the messages of the generated stubs (`pb`)
- `account.apiKey`, `account.id`, `account.connectionIds`, `account.grantId`, `error.connectionId`, `error.toPlain()` and `commandToPlain(command)`
- tools that also show hidden properties (`util.inspect` with `showHidden`, `console.dir` with `showHidden`) show the connection id of a command

Everybody who knows the id of a trial connection can use it.
