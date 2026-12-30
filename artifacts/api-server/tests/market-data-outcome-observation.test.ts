// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { MarketDataService } from "../src/lib/market-data/service";
import type {
  MarketDataProvider,
  ProviderCandleSeries,
  ProviderQuote,
  ProviderSymbol,
} from "../src/lib/market-data/types";

const NOW = Date.UTC(2026, 11, 30, 12);

function marketDataService(providerFeedMode: ProviderQuote["providerFeedMode"] | null = "live") {
  const quote: ProviderQuote = {
    symbol: "XAUUSD",
    exchange: null,
    price: 2000,
    timestamp: NOW,
    marketOpen: true,
    ...(providerFeedMode === null ? {} : { providerFeedMode }),
  };
  const series: ProviderCandleSeries = {
    symbol: "XAUUSD",
    exchange: null,
    exchangeTimezone: "UTC",
    candles: [{
      timestamp: NOW - 30 * 60_000,
      open: 1999,
      high: 2001,
      low: 1998,
      close: 2000,
    }],
  };
  const provider: MarketDataProvider = {
    id: "biquote",
    name: "Biquote",
    fetchQuote: vi.fn(async (_instrument: ProviderSymbol) => quote),
    fetchCandles: vi.fn(async (_instrument: ProviderSymbol) => series),
  };
  return new MarketDataService({
    env: {
      MARKET_DATA_PROVIDER: "biquote",
      BIQUOTE_EXTERNAL_DISPLAY_LICENSED: "true",
      BIQUOTE_FEED_MODE: "live",
      BIQUOTE_LIVE_FEED_VERIFIED: "true",
    },
    clock: () => NOW,
    provider,
  });
}

describe("manual outcome Biquote data source", () => {
  it("returns verified live data only when provider mode and symbol mapping agree", async () => {
    const service = marketDataService();
    const observation = await service.fetchOutcomeObservation("XAUUSD", "30M", "XAUUSD");
    expect(observation.providerId).toBe("biquote");
    expect(observation.dataMode).toBe("live");
    expect(observation.freshness).toBe("fresh");
    expect(observation.candles).toHaveLength(1);
  });

  it("never upgrades provider-delayed metadata to live", async () => {
    const service = marketDataService("delayed");
    const observation = await service.fetchOutcomeObservation("XAUUSD", "30M", "XAUUSD");
    expect(observation.dataMode).toBe("delayed");
  });

  it("keeps unknown provider feed mode unavailable even when live was verified", async () => {
    const service = marketDataService("unknown");
    const observation = await service.fetchOutcomeObservation("XAUUSD", "30M", "XAUUSD");
    expect(observation.dataMode).toBe("unavailable");
  });

  it("keeps missing provider feed mode unavailable even when live was verified", async () => {
    const service = marketDataService(null);
    const observation = await service.fetchOutcomeObservation("XAUUSD", "30M", "XAUUSD");
    expect(observation.dataMode).toBe("unavailable");
  });

  it("rejects a saved provider symbol that no longer matches the current mapping", async () => {
    const service = marketDataService();
    await expect(
      service.fetchOutcomeObservation("XAUUSD", "30M", "BTCUSD"),
    ).rejects.toMatchObject({ kind: "invalid_response" });
  });
});
