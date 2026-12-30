import type { TradingTimeframe } from "@workspace/api-zod";
import {
  BiquoteMarketDataService,
  TRADING_TIMEFRAME_TO_BIQUOTE_INTERVAL,
  toConfirmedTradingCandles,
} from "./biquote";
import type {
  MarketDataProvider,
  ProviderCandleSeries,
  ProviderQuote,
  ProviderSymbol,
} from "./types";

const MAX_CONFIRMED_CANDLES = 200;

export interface BiquoteProviderOptions {
  service?: BiquoteMarketDataService;
  fetcher?: typeof fetch;
  clock?: () => number;
  baseUrl?: string;
  timeoutMs?: number;
  maxQuoteAgeMs?: number;
}

export class BiquoteProvider implements MarketDataProvider {
  readonly id = "biquote" as const;
  readonly name = "Biquote" as const;

  private readonly service: BiquoteMarketDataService;

  constructor(options: BiquoteProviderOptions = {}) {
    this.service =
      options.service ??
      new BiquoteMarketDataService({
        fetcher: options.fetcher,
        clock: options.clock,
        baseUrl: options.baseUrl,
        timeoutMs: options.timeoutMs,
        maxQuoteAgeMs: options.maxQuoteAgeMs,
      });
  }

  async fetchQuote(instrument: ProviderSymbol): Promise<ProviderQuote> {
    const quote = await this.service.getQuote(instrument.symbol);
    return {
      symbol: quote.symbol,
      exchange: quote.exchange ?? instrument.exchange ?? null,
      price: quote.mid,
      timestamp: quote.lastQuoteAt,
      marketOpen: quote.marketOpen,
      providerFeedMode: quote.providerFeedMode,
      stale: quote.stale,
      delayed: quote.delayed,
      quoteAgeSeconds: quote.quoteAgeSeconds,
      freshnessIssues: quote.freshnessIssues,
      bid: quote.bid,
      ask: quote.ask,
      spread: quote.spread,
    };
  }

  async fetchCandles(
    instrument: ProviderSymbol,
    timeframe: TradingTimeframe,
  ): Promise<ProviderCandleSeries> {
    const interval = TRADING_TIMEFRAME_TO_BIQUOTE_INTERVAL[timeframe];
    const series = await this.service.getCandles(instrument.symbol, interval, {
      limit: MAX_CONFIRMED_CANDLES,
    });
    const confirmedCandles = toConfirmedTradingCandles(series).slice(
      -MAX_CONFIRMED_CANDLES,
    );

    return {
      symbol: series.symbol,
      exchange: instrument.exchange ?? null,
      exchangeTimezone: "UTC",
      candles: confirmedCandles,
    };
  }
}
