# PipPilotAi market-data provider setup

The server supports Twelve Data and Biquote through a common provider interface. Provider-backed analysis remains disabled until its server-side configuration is complete. CSV imports remain available as a separate analysis path.

## Provider decision

### Twelve Data adapter

Twelve Data remains selectable with `MARKET_DATA_PROVIDER=twelvedata`. Its adapter retains the existing quote and time-series behavior, time-zone normalization, mapping requirements, and credential handling.

The default verified mappings are XAU/USD, BTC/USD, and supported six-letter forex pairs. Other BTC quote pairs and all broker-specific CFD/index contracts require an explicit mapping because their exact provider symbol, exchange, and entitlement have not been verified. A mapping is not proof that the provider offers or licenses that symbol.

The provider's official business pricing lists a free evaluation tier with 8 credits per minute and an 800-credit daily cap. The Venture business tier was listed from **$149/month** with 610 credits per minute and external display for eligible markets. Individual plans are for personal/internal use, not public commercial display. Exchange fees, non-US market approval, redistribution rights, and the exact symbol's entitlement may add requirements. External display does not imply permission to redistribute raw data. Confirm the account's exact rights with the provider before enabling display.

An analysis makes five provider calls (one quote plus four time-series requests); Twelve Data documents one credit per symbol for each of these endpoints. Local request limits default conservatively to 8 credits/minute and 800/day. Increase them only to match the account's contractual quota. The in-memory limiter is per server process; it is not a shared quota across multiple deployment replicas.

### Biquote adapter

Biquote uses the fixed server-side API base `https://biquote.io/api`. It validates quote identity, positive bid/ask/mid values, provider-reported status, timestamps, freshness, and OHLC bar bounds. It caches quotes briefly, deduplicates concurrent requests, excludes developing candles from analysis, and treats zero FX/CFD volume as unavailable rather than traded volume. No Biquote API key is read or required by this adapter.

Default provider mappings are XAUUSD, BTCUSD, EURUSD, and US30. Unknown instruments and broker aliases require an exact `BIQUOTE_SYMBOL_MAP_JSON` mapping; Biquote mappings cannot contain exchange names. The legacy public landing route only accepts XAUUSD, EURUSD, and US30, but it is disabled and returns no quote or OHLC data. No database migration or persistent provider override is used.

Live Biquote data is rejected at configuration time unless `BIQUOTE_LIVE_FEED_VERIFIED=true` is explicitly set. Provider-reported delayed data is labeled delayed even when the configured mode is live. Closed, stale, invalid, unknown-session, or future-dated quotes are not returned as current prices and cannot produce live signals. These safeguards do not establish feed entitlements or licensing rights; verify those directly with Biquote before setting any approval variable.

### Other providers reviewed

- **Alpha Vantage:** its official pricing page lists 25 requests/day on the free tier and paid tiers starting at $49.99/month. Its API covers several asset classes, but exact entitlements for these instruments/timeframes and suitable display rights were not verified for this product. The workspace connection found was an MCP connector, not a ready application API credential. No adapter was added.
- **Coinbase Exchange public market data:** public candle endpoints exist, but the Market Data Terms restrict use to personal/research contexts and do not permit third-party app display/derived works without written consent. It is not used by PipPilotAi.

The server-side `MarketDataProvider` interface keeps both adapters selectable. The Twelve Data analysis choice is independent from Biquote snapshot display selection; Biquote is not forced over an existing provider setting. CSV import remains the working fallback.

## Server-only configuration

Do not prefix these settings with `VITE_`. Keep `TWELVE_DATA_API_KEY` in Replit Secrets so it is available only to the Express runtime. Never put it in a browser environment variable, request body, response, error message, or application log. The Biquote adapter has no API key setting.

Required settings:

For Twelve Data analysis:

- `MARKET_DATA_PROVIDER=twelvedata`
- `TWELVE_DATA_API_KEY` — provider credential, stored as a server-side secret
- `MARKET_DATA_EXTERNAL_DISPLAY_LICENSED=true` — set only after confirming written external-display and applicable exchange/region rights
- `MARKET_DATA_FEED_MODE=live` or `delayed` — must reflect the account's actual feed entitlement
- `MARKET_DATA_SYMBOL_MAP_JSON` — optional JSON object mapping broker aliases and non-default pairs to exact provider symbols; required for unverified BTC pairs and CFD/index contracts
- `MARKET_DATA_CREDITS_PER_MINUTE` and `MARKET_DATA_CREDITS_PER_DAY` — optional local safeguards; defaults are 8 and 800

For Biquote analysis, set `MARKET_DATA_PROVIDER=biquote`, `BIQUOTE_EXTERNAL_DISPLAY_LICENSED=true`, and `BIQUOTE_FEED_MODE=delayed` (or `live` only with `BIQUOTE_LIVE_FEED_VERIFIED=true`). `BIQUOTE_SYMBOL_MAP_JSON`, `BIQUOTE_REQUESTS_PER_MINUTE`, and `BIQUOTE_REQUESTS_PER_DAY` are optional server-side settings; request limits default to 8/minute and 800/day. If `BIQUOTE_FEED_MODE` is absent, `MARKET_DATA_FEED_MODE` is used.

For protected dashboard and Trading snapshots, additionally set `BIQUOTE_MEMBER_DISPLAY_ENABLED=true`. Member display requires this explicit server-side flag, `BIQUOTE_EXTERNAL_DISPLAY_LICENSED=true`, valid Biquote symbol mappings, and an explicit feed classification. It does not depend on `MARKET_DATA_PUBLIC_DISPLAY_PROVIDER`, `MARKET_DATA_PUBLIC_DISPLAY_ENABLED`, or `BIQUOTE_PUBLIC_DISPLAY_LICENSED`, and it does not change `MARKET_DATA_PROVIDER`.

## Public landing prices

The compatibility route `GET /api/market-data/landing/{symbol}` is disabled. A valid allowlisted request below the preserved rate limit returns HTTP 503 with an unavailable error and no quote or OHLC data; invalid symbols return 400 and excess requests return 429. The route does not contact Biquote. The landing page displays an unavailable state instead of a price.

No environment variable or combination of licensing/feed settings can enable this public route. In particular, `BIQUOTE_MEMBER_DISPLAY_ENABLED`, `MARKET_DATA_PUBLIC_DISPLAY_ENABLED`, and `BIQUOTE_PUBLIC_DISPLAY_LICENSED` do not activate public landing quotes. Do not set these flags to try to enable the route. This does not change the authenticated member snapshot path or its membership checks.

Twelve Data mapping example (replace placeholders only after verifying the instrument and exchange in the provider catalog):

```json
{
  "US30": { "symbol": "provider-specific-symbol", "exchange": "provider-exchange" },
  "US100": { "symbol": "provider-specific-symbol", "exchange": "provider-exchange" }
}
```

The configuration readiness endpoint does not return the credential or symbol-map contents. It reports `configuration_required` until provider credentials, feed classification, and display approval are present. A valid anonymous landing request below the rate limit always returns unavailable without contacting Biquote, regardless of configuration.

## Data handling

- Provider responses are validated before analysis; timestamps are converted using UTC for intraday data and provider exchange timezone for daily data.
- Bitcoin is treated as 24/7. Other instruments require provider confirmation that the market is open before a current signal can be shown; unknown or closed sessions are not treated as continuous trading.
- A live signal requires a fresh quote and four sufficiently long, fresh timeframes. Delayed feeds, stale data, closed/unknown sessions, missing candles, malformed data, or provider failures return no live signal.
- Biquote quotes are cached for up to five seconds and candles for up to 15 seconds; provider-backed analysis bundles are cached for 15 seconds. Freshness is re-evaluated when a cached quote is read. Expired or stale data is not labeled live.
- The anonymous landing quote endpoint is disabled; no public quote or candle API is exposed. Protected workspace market-data routes remain membership-gated.
- Provider timeouts, provider quota responses, a per-user request limit, and conservative process-local credit budgets are enforced. A provider's own account-wide quota remains the final safeguard across application replicas.

Official sources:

- [Twelve Data business pricing](https://twelvedata.com/pricing-business)
- [Twelve Data time-series API](https://twelvedata.com/docs/market-data/time-series)
- [Twelve Data quote API](https://twelvedata.com/docs/market-data/quote)
- [Twelve Data symbol search](https://twelvedata.com/docs/discovery/symbol-search)
- [Twelve Data commercial and personal use](https://support.twelvedata.com/en/articles/5332349-commercial-and-personal-usage)
- [Twelve Data API credits](https://support.twelvedata.com/en/articles/5615854-credits)
- [Alpha Vantage pricing](https://www.alphavantage.co/premium/)
- [Coinbase Market Data Terms](https://www.coinbase.com/legal/market_data)
