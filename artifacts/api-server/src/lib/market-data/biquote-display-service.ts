import type { MarketDataSnapshotResponse } from "@workspace/api-zod";
import { BiquoteMarketDataService, resolveBiquoteFeedMode } from "./biquote";
import {
  createBiquoteClient,
  sharedBiquoteClient,
  readBiquoteMemberDisplayConfiguration,
  readBiquotePublicDisplayConfiguration,
  resolveBiquoteSymbol,
} from "./config";
import { MarketDataProviderError } from "./types";

const REQUEST_WINDOW_MS = 60_000;
const REQUEST_LIMIT = 60;
const MAX_CALLER_ENTRIES = 10_000;

export interface BiquoteDisplayServiceOptions {
  env?: Record<string, string | undefined>;
  clock?: () => number;
  fetcher?: typeof fetch;
  service?: BiquoteMarketDataService;
}

export class BiquoteDisplayService {
  private readonly env: Record<string, string | undefined>;
  private readonly clock: () => number;
  private readonly provider: BiquoteMarketDataService;
  private readonly callerRequests = new Map<string, number[]>();

  constructor(options: BiquoteDisplayServiceOptions = {}) {
    this.env = options.env ?? process.env;
    this.clock = options.clock ?? Date.now;
    this.provider = options.service ?? (options.env || options.clock || options.fetcher
      ? createBiquoteClient(this.env, this.clock, options.fetcher ?? fetch)
      : sharedBiquoteClient);
  }

  private checkCallerLimit(callerKey: string, now: number): boolean {
    const recent = (this.callerRequests.get(callerKey) ?? [])
      .filter((timestamp) => timestamp > now - REQUEST_WINDOW_MS);
    if (recent.length >= REQUEST_LIMIT) {
      this.callerRequests.set(callerKey, recent);
      return false;
    }
    recent.push(now);
    this.callerRequests.set(callerKey, recent);

    if (this.callerRequests.size > MAX_CALLER_ENTRIES) {
      for (const [key, timestamps] of this.callerRequests) {
        if (timestamps.every((timestamp) => timestamp <= now - REQUEST_WINDOW_MS)) {
          this.callerRequests.delete(key);
        }
      }
      if (this.callerRequests.size > MAX_CALLER_ENTRIES) {
        const oldestKey = this.callerRequests.keys().next().value;
        if (oldestKey !== undefined) this.callerRequests.delete(oldestKey);
      }
    }
    return true;
  }

  async getSnapshot(
    requestedSymbol: string,
    callerKey: string,
    audience: "landing" | "member" = "landing",
  ): Promise<MarketDataSnapshotResponse> {
    const canonicalSymbol = requestedSymbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!canonicalSymbol || canonicalSymbol.length > 32) {
      throw new MarketDataProviderError(
        "unsupported_symbol",
        "The requested market symbol is invalid.",
      );
    }

    const config = audience === "member"
      ? readBiquoteMemberDisplayConfiguration(this.env)
      : readBiquotePublicDisplayConfiguration(this.env);
    if (!config.enabled) {
      return {
        providerId: "none",
        providerName: "Biquote",
        symbol: canonicalSymbol,
        providerSymbol: null,
        dataMode: "unavailable",
        freshness: "unavailable",
        quote: null,
        lastSuccessfulUpdateAt: null,
        message: config.message,
      };
    }

    if (!config.feedMode) {
      return {
        providerId: "biquote",
        providerName: "Biquote",
        symbol: canonicalSymbol,
        providerSymbol: null,
        dataMode: "unavailable",
        freshness: "unavailable",
        quote: null,
        lastSuccessfulUpdateAt: null,
        message: config.message,
      };
    }

    const now = this.clock();
    if (!this.checkCallerLimit(callerKey, now)) {
      throw new MarketDataProviderError(
        "rate_limited",
        "Market snapshot requests are limited. Wait before trying again.",
        60,
      );
    }

    const providerSymbol = resolveBiquoteSymbol(
      canonicalSymbol,
      config.symbolMappings,
      requestedSymbol,
    );
    if (audience === "landing" && providerSymbol.symbol !== canonicalSymbol) {
      throw new MarketDataProviderError("unsupported_symbol", "Public symbol not approved.");
    }
    const quote = await this.provider.getQuote(providerSymbol.symbol);
    if (!quote.isFresh) {
      return {
        providerId: "biquote",
        providerName: "Biquote",
        symbol: canonicalSymbol,
        providerSymbol: providerSymbol.symbol,
        dataMode: "unavailable",
        freshness: "stale",
        quote: null,
        lastSuccessfulUpdateAt: null,
        message: "Biquote returned a stale, closed-session, or unverified quote. No current price is displayed.",
      };
    }

    const dataMode = resolveBiquoteFeedMode(config.feedMode, quote.providerFeedMode);
    if (!dataMode) {
      return {
        providerId: "biquote",
        providerName: "Biquote",
        symbol: canonicalSymbol,
        providerSymbol: providerSymbol.symbol,
        dataMode: "unavailable",
        freshness: "unavailable",
        quote: null,
        lastSuccessfulUpdateAt: null,
        message: "Biquote feed mode is unknown. No price is displayed.",
      };
    }


    return {
      providerId: "biquote",
      providerName: "Biquote",
      symbol: canonicalSymbol,
      providerSymbol: providerSymbol.symbol,
      dataMode,
      freshness: "fresh",
      quote: {
        symbol: quote.symbol,
        exchange: quote.exchange,
        price: quote.mid,
        timestamp: quote.lastQuoteAt,
        marketOpen: quote.marketOpen,
      },
      lastSuccessfulUpdateAt: quote.lastQuoteAt,
      message: dataMode === "live"
        ? "Biquote quote is current and the provider confirms the market is open."
        : "This Biquote feed is classified as delayed; it is not labelled live.",
    };
  }
}

export function createDefaultBiquoteDisplayService(
  options: BiquoteDisplayServiceOptions = {},
): BiquoteDisplayService {
  return new BiquoteDisplayService(options);
}

export const defaultBiquoteDisplayService = createDefaultBiquoteDisplayService();
