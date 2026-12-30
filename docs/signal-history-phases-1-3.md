# Signal History Phases 1–3

Signal History contains genuine Biquote-backed analysis records only. It does
not generate demo rows, and an unavailable ledger is shown as an error rather
than an empty history. The API requires the existing approved-membership
middleware and derives the owner from the verified server-side session.

## Persistence and retrieval

The provider analysis endpoint accepts a stable `analysisRequestId` UUID.
Retries of that request return the same saved Biquote analysis; reusing the
identifier for another instrument is rejected. Only analyses whose selected
provider is Biquote are written to `signal_ledger`. Twelve Data remains
available for analysis but is not stored in the Biquote-only ledger.

The authenticated `GET /workspace/signals` route returns user-owned records
with descending keyset pagination. Cursor contents are validated and bound to
the selected decision filter. The browser does not query Supabase directly.

## Outcome monitoring

Outcome evaluation uses complete, fresh, live Biquote candles and the saved
provider symbol mapping. It supports `30M`, `1H`, `4H`, and `1D` signal setup
timeframes. Evaluation begins with the first candle that opens at or after
signal generation, considers no more than the next two candles, and stops at
the earlier of that window's end or the original signal expiry.

The evaluator never treats delayed, stale, incomplete, mismatched, or invalid
data as a price-level outcome. Provider outages and invalid market data are
recorded separately as inconclusive observations. Each signal is isolated so
one record failure does not stop the rest of a monitoring run.

Outcome records are theoretical OHLC observations, not broker fills, order
execution, or realized profit and loss. `NO_TRADE`, non-actionable, ambiguous,
insufficient-data, and expired signals are excluded from the decisive
target-versus-stop statistics. Repeated source observations are protected by
an idempotency key.

Monitoring is manual. An operator may invoke:

```sh
pnpm exec tsx artifacts/api-server/src/jobs/run-signal-outcome-monitor.ts
```

No application scheduler or automatic recurring job is installed. The command
uses the current production market-data service and its server-side provider
configuration. It does not apply database migrations; it expects the existing
`signal_ledger`, `signal_outcome_events`, and server-side outcome functions.

The member endpoints return only the authenticated member's saved records:

- `GET /workspace/signals`
- `GET /workspace/signal-outcomes/events`
- `GET /workspace/signal-outcomes/latest`
- `GET /workspace/signal-outcomes/event`
- `GET /workspace/signal-outcomes/stats`

Outcome endpoints share a per-member process-local request limit. Deployments
with multiple API processes should use the platform's shared rate-limit
facility before increasing these limits.
