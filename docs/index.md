# NodeTradeLocker

Node.js and TypeScript SDK for the MetaRPC TradeLocker API. You read accounts, stream prices and trade over gRPC. You run no trading terminal.

!!! warning "Demo accounts only for now"
    The production service currently accepts TradeLocker demo accounts, not live ones.

!!! warning "Money"
    An open connection is billed until `disconnect`. The first hour is the minimum. Closing your program does not stop it.

| Page | What you find there |
| :-- | :-- |
| [Getting started](getting-started.md) | install, sign in, read your balance |
| [Sign-in and billing](sign-in.md) | keys, trial, sign-in, connections and what they cost |
| [Trading safely](trading-safely.md) | what to do when an answer is lost |
| [Streaming](streaming.md) | live quotes, trades and account figures |
| [Errors](errors.md) | error types and codes |
| [TradeLockerAccount](account.md) | every API call |
| [TradeLockerService](service.md) | symbol names and plain values |
| [TradeLockerSugar](sugar.md) | one-line trading |
