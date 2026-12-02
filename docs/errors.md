# Errors

| Class | When |
| :-- | :-- |
| `ApiException` | the service refused the call, or the call failed |
| `TradeOutcomeUnknownError` (an `ApiException`) | a trade lost its answer, see [Trading safely](trading-safely.md) |
| `TypeError`, `RangeError` | the request is wrong; nothing was sent |

`ApiException` has:

- `code`: a stable reason such as `TERMINAL_INSTANCE_NOT_FOUND`, or the gRPC status name such as `DEADLINE_EXCEEDED`
- `statusCode`: the gRPC status number
- `message`: the text from the service
- `clientRequestId` and `connectionId`: on errors of trading calls
- `isRefusal`: true when the service really refused the call
- `nothingSent`: true when the SDK stopped before anything was sent
- `command`, `results`: what was known when you stopped a helper
- `cause`: the original error

A refused trade is not an exception. It is a normal `Command` with `state` `REJECTED` and an `errorCode`.

## Codes

| Code | Meaning |
| :-- | :-- |
| `API_KEY_REQUIRED`, `API_KEY_INVALID`, `CONTRACTOR_NOT_FOUND` | the API key is missing or unknown |
| `API_KEY_READ_ONLY` | a read-only key cannot sign in, connect or trade |
| `AUTHORITY_UNAVAILABLE`, `AUTHORITY_BUSY` | the key cannot be checked right now; try again |
| `INSUFFICIENT_FUNDS` | top up your balance |
| `GRANT_NOT_FOUND`, `GRANT_LIMIT_REACHED` | sign in again / too many sign-ins |
| `TERMINAL_INSTANCE_NOT_FOUND` | the connection is unknown, closed or expired: connect again |
| `CONNECTION_ID_INVALID` | the id is not a GUID |
| `CONNECTION_ID_IN_USE` | the id belongs to another account or owner |
| `SESSION_LIMIT_REACHED` | too many open connections (100, trial: 3 per sign-in): disconnect some |
| `TRIAL_EXPIRED` | the trial is over |
| `TRIAL_RATE_LIMITED`, `TRIAL_CAPACITY_REACHED` | too many trials right now; try later |
| `TRIAL_ACCOUNT_LIMIT` | this broker account used its trials for today |
| `REAUTHENTICATION_REQUIRED`, `HTTP_401`, `HTTP_403`, `CH_ACCESS_TOKEN_INVALID`, `OA_AUTH_TOKEN_EXPIRED` | the broker sign-in expired: sign in again |
| `RATE_LIMITED` | the broker wants fewer requests; wait |
| `PROVIDER_UNAVAILABLE`, `SERVICE_STARTING` | try again in a moment |
| `ENVIRONMENT_MISMATCH` | a live account on the demo service |
| `SYMBOL_NOT_FOUND`, `SYMBOL_AMBIGUOUS` | no such symbol / several symbols fit the name |
| `POSITION_NOT_FOUND`, `ORDER_NOT_FOUND` | no such position or order |
| `REQUIRED_MARGIN_UNSUPPORTED` | the provider cannot tell the margin |
| `RECONNECT_UNSUPPORTED` | the provider cannot rebuild its link |
| `TRADE_OUTCOME_UNKNOWN` | see [Trading safely](trading-safely.md) |
| `STREAM_ENDED`, `STREAM_SILENT` | only in `onReconnect`: the stream is opened again |
| `CONNECTION_CHANGED` | the connection was closed, or its id now belongs to another account; nothing was sent |
| `AMBIGUOUS_REQUEST_ID` | this request id was used on several connections: give the `connectionId` |
| `CLIENT_CLOSED`, `CANCELLED`, `EMPTY_REPLY` | made by the SDK |

Other codes come from the broker as they are.

## Retries

| Call | Retried |
| :-- | :-- |
| reads | up to 3 tries on `UNAVAILABLE`, after 0.25 and 0.5 seconds |
| trades | never |
| sign-in, connect, reconnect, disconnect | never |
| streams | opened again, see [Streaming](streaming.md) |

A call may take 30 seconds. Change it with the `callTimeoutMs` option, or `timeoutMs` for one call. All times are milliseconds from 1 to 2147483647.

## Limits

- `history` and `bars`: `limit` 1 to 1000 (the Service layer uses 1000), a range of at most 31 days. So one call gives about 4 weekly bars or 1 monthly bar. When `hasMore` is true, ask again for a smaller range.
- Quote streams: 1 to 20 symbols.
- `history` usually returns only the **current broker session**, whatever range you ask for. Check `coverage`: `CURRENT_PROVIDER_SESSION` or `REQUESTED_INTERVAL`. `profit` of a deal is usually absent.

## Network

The connection uses TLS. Plain `http://` works only for localhost, 127.0.0.1 and [::1]. Redirects are never followed, so your key cannot reach another host.
