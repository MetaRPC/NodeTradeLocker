# Streaming

Streams are async iterators.

```ts
const symbol = await service.symbol('EURUSD');
for await (const event of account.onQuotes([symbol.id])) {
  console.log(event.quote?.bid, event.quote?.ask);
}
```

| Method | Events |
| :-- | :-- |
| `onQuotes(symbolIds)` | live quotes of 1 to 20 symbols |
| `onTrade()` | the full list of positions and orders, see below |
| `onAccount()` | account figures, at least once a second |

## onTrade repeats the list

`onTrade` sends the full list on every change **and repeats it while nothing changes** (about 10 times a second on TradeLocker, about once a second on cTrader). Compare it with the previous list to find changes. One event is not one change.

## Stop a stream

Leave the loop with `break`, abort a signal, or call `account.close()`. All end quietly.

```ts
const stop = new AbortController();
setTimeout(() => stop.abort(), 30_000);
for await (const event of account.onTrade({ signal: stop.signal })) { /* ... */ }
```

## One stream, one connection

A stream stays on the connection that was current when you created it, also when it subscribes again after you connected another account. When that connection is gone it ends with `TERMINAL_INSTANCE_NOT_FOUND`.

## Reconnects

The SDK subscribes again when

- the service ends the stream (it does so when it is updated), code `STREAM_ENDED`
- the service is unavailable, overloaded or the connection is cut
- the broker limits requests (`RATE_LIMITED`) or the service asks to start again
- no event arrived for 45 seconds, code `STREAM_SILENT` (a quiet market looks the same). Change it with `streamSilenceMs`

It waits 0.5 to 10 seconds. The wait grows until an event arrives. `sequence` then starts again. `onReconnect` tells you; it runs on the event loop and its errors are ignored:

```ts
account.onQuotes([symbol.id], {
  onReconnect: ({ stream, attempt, waitMs, cause }) => console.log(stream, 'lost', cause.code, 'try', attempt, 'in', waitMs, 'ms'),
});
```

Any other error ends the loop with an `ApiException`.
