# Sign-in, connections and billing

!!! warning "Money"
    An open connection is billed until `disconnect`. The first hour is the minimum. Closing your program or calling `close()` does not stop it.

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
await account.authenticateWithPassword(email, password, server);
```

The password is sent once and not kept by the SDK.

## Choose the account

```ts
for (const a of account.accounts) console.log(a.accountNumber, a.name, a.live ? 'LIVE' : 'demo');
await account.connect(chosen.accountId); // let the user choose; the list can be empty
```

## Grants and connections

- A sign-in gives a grant. The account object keeps it in `grantId`. With it you can connect again without a new sign-in: `connect(accountId, grantId)`.
- `connect` opens one account and sets `id`. The SDK makes a new GUID for every `connect`. Give your own `id` to the constructor to use the same connection on every run. Then `connectByToken()` checks it without a new sign-in.
- **Connecting again does not close the earlier connection.** `connectionIds` lists every connection that is still open. `disconnect(connectionId)` closes one.
- When the answer to `connect` is lost, the error's `connectionId` is the id that was tried. Repeat safely with `connect(accountId, grantId, { connectionId })`, or pass it to `disconnect`.
- `reconnect()` repairs the broker link. `disconnect()` closes the connection. Positions and orders stay at the broker.
- Sign-in, `connect`, `reconnect` and `disconnect` are not retried.

```ts
try {
  await account.connect(chosen.accountId);
  // ...
} finally {
  for (const id of account.connectionIds) await account.disconnect(id);
  account.close();
}
```
