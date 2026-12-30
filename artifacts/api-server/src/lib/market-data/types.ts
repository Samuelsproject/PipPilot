import type { TradingCandle, TradingTimeframe } from "@workspace/api-zod";

export interface ProviderSymbol {
  symbol: string;
  exchange?: string;
}

export type ProviderQuoteFreshnessIssue =
  | "provider_reported_stale"
  | "quote_too_old"
  | "invalid_timestamp"
  | "market_closed"
  | "market_status_unknown";

export type ProviderFeedMode = "live" | "delayed" | "unknown";

export interface ProviderQuote {
  symbol: string;
  exchange: string | null;
  price: number;
  timestamp: number;
  marketOpen: boolean | null;
  providerFeedMode?: ProviderFeedMode;
  stale?: boolean;
  delayed?: boolean;
  quoteAgeSeconds?: number | null;
  freshnessIssues?: ProviderQuoteFreshnessIssue[];
  bid?: number;
  ask?: number;
  spread?: number;
}

export type MarketDataProviderId = "twelvedata" | "biquote";

export interface ProviderCandleSeries {
  symbol: string;
  exchange: string | null;
  exchangeTimezone: string;
  candles: TradingCandle[];
}

export interface MarketDataProvider {
  readonly id: MarketDataProviderId;
  readonly name: string;
  fetchQuote(instrument: ProviderSymbol): Promise<ProviderQuote>;
  fetchCandles(
    instrument: ProviderSymbol,
    timeframe: TradingTimeframe,
  ): Promise<ProviderCandleSeries>;
}

export type MarketDataFailureKind =
  | "timeout"
  | "rate_limited"
  | "unavailable"
  | "invalid_response"
  | "unsupported_symbol"
  | "not_configured";

export class MarketDataProviderError extends Error {
  constructor(
    readonly kind: MarketDataFailureKind,
    message: string,
    readonly retryAfterSeconds: number | null = null,
    readonly freshnessIssue?: ProviderQuoteFreshnessIssue,
  ) {
    super(message);
    this.name = "MarketDataProviderError";
  }
}
