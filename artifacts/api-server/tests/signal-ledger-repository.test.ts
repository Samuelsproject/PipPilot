// @vitest-environment node
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { SupabaseSignalLedgerRepository } from "../src/lib/signal-ledger/repository";
import type { MarketDataAnalysisResult } from "../src/lib/market-data/service";
import { analyzeTrading } from "../src/lib/trading-analysis";

const USER_ID = "22222222-2222-4222-8222-222222222222";
const REQUEST_ID = "44444444-4444-4444-8444-444444444444";
const RECORD_ID = "55555555-5555-4555-8555-555555555555";
const NOW = Date.UTC(2026, 11, 30, 10);

function analysis(): MarketDataAnalysisResult {
  const result = analyzeTrading(
    { symbol: "XAUUSD", timeframes: { "30M": [], "1H": [], "4H": [], "1D": [] } },
    NOW,
  );
  return {
    providerId: "biquote",
    providerName: "Biquote",
    providerSymbol: "XAUUSD",
    providerExchange: null,
    dataMode: "live",
    freshness: "fresh",
    quote: {
      symbol: "XAUUSD",
      exchange: null,
      price: 2000,
      timestamp: NOW,
      marketOpen: true,
    },
    lastSuccessfulUpdateAt: NOW,
    warnings: [],
    sourceTimeframes: (["1D", "4H", "1H", "30M"] as const).map((timeframe) => ({
      timeframe,
      latestCandleTimestamp: NOW - 1,
      candleCount: 100,
      dataStatus: "available",
    })),
    analysis: {
      ...result,
      requestedSymbol: "XAUUSD",
      canonicalSymbol: "XAUUSD",
      dataSource: "provider_live",
      analysisTimestamp: NOW,
      lastMarketTimestamp: NOW,
      marketFreshness: "fresh",
      currentPrice: 2000,
    },
  };
}

function rowFor(value: MarketDataAnalysisResult) {
  const signal = value.analysis.signal;
  return {
    id: RECORD_ID,
    user_id: USER_ID,
    analysis_request_id: REQUEST_ID,
    requested_symbol: "XAUUSD",
    provider_id: "biquote",
    provider_symbol: "XAUUSD",
    provider_exchange: null,
    decision: signal.decision,
    signal_status: signal.status,
    setup_timeframe: signal.setupTimeframe,
    generated_at: new Date(NOW).toISOString(),
    data_mode: "live",
    freshness: "fresh",
    quote_timestamp: new Date(NOW).toISOString(),
    source_timeframes: value.sourceTimeframes,
    reference_price: 2000,
    entry_price: signal.entryPrice,
    entry_low: signal.entryLow,
    entry_high: signal.entryHigh,
    stop_loss: signal.stopLoss,
    targets: signal.targets,
    confluence_score: null,
    confidence_explanation: signal.confidenceExplanation,
    source_fingerprint: "a".repeat(64),
    analysis_provenance: { providerId: "biquote" },
    analysis_snapshot: value,
    warnings: [],
  };
}

describe("Biquote signal ledger repository", () => {
  it("scopes idempotency lookup to the authenticated member", async () => {
    const maybeSingle = vi.fn(async () => ({ data: null, error: null }));
    const builder = {
      select: vi.fn(() => builder),
      eq: vi.fn(() => builder),
      maybeSingle,
    };
    const from = vi.fn(() => builder);
    const repository = new SupabaseSignalLedgerRepository(
      () => ({ from } as unknown as SupabaseClient),
    );

    await repository.findByRequestId(USER_ID, REQUEST_ID);

    expect(from).toHaveBeenCalledWith("signal_ledger");
    expect(builder.eq).toHaveBeenNthCalledWith(1, "user_id", USER_ID);
    expect(builder.eq).toHaveBeenNthCalledWith(2, "analysis_request_id", REQUEST_ID);
  });

  it("saves a genuine Biquote analysis with the per-user idempotency key", async () => {
    const value = analysis();
    const row = rowFor(value);
    const maybeSingle = vi.fn(async () => ({ data: row, error: null }));
    const builder = {
      upsert: vi.fn(() => builder),
      select: vi.fn(() => builder),
      maybeSingle,
    };
    const from = vi.fn(() => builder);
    const repository = new SupabaseSignalLedgerRepository(
      () => ({ from } as unknown as SupabaseClient),
    );

    const saved = await repository.saveAnalysis(USER_ID, REQUEST_ID, value);
    const [payload, options] = builder.upsert.mock.calls[0] as [
      Record<string, unknown>,
      { onConflict: string; ignoreDuplicates: boolean },
    ];

    expect(saved.record.id).toBe(RECORD_ID);
    expect(saved.analysis.providerId).toBe("biquote");
    expect(options).toEqual({
      onConflict: "user_id,analysis_request_id",
      ignoreDuplicates: true,
    });
    expect(payload.user_id).toBe(USER_ID);
    expect(payload.analysis_request_id).toBe(REQUEST_ID);
    expect(payload.provider_id).toBe("biquote");
    expect(payload.source_fingerprint).toMatch(/^[a-f0-9]{64}$/);
  });
});
