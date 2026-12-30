// @vitest-environment node
import { describe, expect, it } from "vitest";
import { evaluateSignalOutcome } from "../src/lib/signal-outcomes/evaluator";
import type {
  SignalOutcomeCandidate,
  SignalOutcomeMarketSnapshot,
} from "../src/lib/signal-outcomes/types";

const base = Date.UTC(2026, 11, 30, 10, 0);

function signal(
  timeframe: SignalOutcomeCandidate["setupTimeframe"] = "30M",
  overrides: Partial<SignalOutcomeCandidate> = {},
): SignalOutcomeCandidate {
  const interval = { "30M": 1_800_000, "1H": 3_600_000, "4H": 14_400_000, "1D": 86_400_000 }[timeframe];
  const generatedAt = new Date(base + 5 * 60_000);
  return {
    id: "11111111-1111-4111-8111-111111111111",
    instrument: "EURUSD",
    providerSymbol: "EURUSD",
    providerExchange: null,
    providerId: "biquote",
    userId: "22222222-2222-4222-8222-222222222222",
    decision: "BUY",
    status: "valid",
    setupTimeframe: timeframe,
    generatedAt,
    dataMode: "live",
    freshness: "fresh",
    quoteTimestamp: new Date(base),
    sourceTimeframes: ["30M", "1H", "4H", "1D"].map((item) => ({
      timeframe: item as SignalOutcomeCandidate["setupTimeframe"],
      latestCandleTimestamp: base,
      candleCount: 100,
      dataStatus: "available" as const,
    })),
    referencePrice: 100,
    entryPrice: 100,
    entryLow: 99,
    entryHigh: 101,
    stopLoss: 95,
    targets: [{ label: "TP1", price: 110, riskReward: 2 }],
    confluenceScore: 80,
    confidenceExplanation: "Fresh live Biquote analysis.",
    expiresAt: generatedAt.getTime() + interval * 20,
    ...overrides,
  };
}

function snapshot(
  timeframe: SignalOutcomeCandidate["setupTimeframe"],
  candles: SignalOutcomeMarketSnapshot["candles"],
  overrides: Partial<SignalOutcomeMarketSnapshot> = {},
): SignalOutcomeMarketSnapshot {
  const interval = { "30M": 1_800_000, "1H": 3_600_000, "4H": 14_400_000, "1D": 86_400_000 }[timeframe];
  return {
    providerId: "biquote",
    providerSymbol: "EURUSD",
    timeframe,
    dataMode: "live",
    freshness: "fresh",
    fetchedAt: base + interval * 3,
    candles,
    ...overrides,
  };
}

function candle(timestamp: number, values: Partial<SignalOutcomeMarketSnapshot["candles"][number]> = {}) {
  return {
    timestamp,
    open: 103,
    high: 104,
    low: 102,
    close: 103,
    complete: true,
    ...values,
  };
}

function expiryBoundaryTimes(timeframe: SignalOutcomeCandidate["setupTimeframe"]) {
  const interval = { "30M": 1_800_000, "1H": 3_600_000, "4H": 14_400_000, "1D": 86_400_000 }[timeframe];
  const firstCandleAt = Math.ceil((base + 5 * 60_000) / interval) * interval;
  const boundaryCandleAt = firstCandleAt + interval;
  return {
    firstCandleAt,
    boundaryCandleAt,
    expiresAt: boundaryCandleAt + interval / 2,
    now: boundaryCandleAt + interval + 10 * 60_000,
  };
}

describe("signal outcome evaluation", () => {
  it.each(["30M", "1H", "4H", "1D"] as const)(
    "uses two post-generation complete candles for %s signals",
    (timeframe) => {
      const item = signal(timeframe);
      const interval = { "30M": 1_800_000, "1H": 3_600_000, "4H": 14_400_000, "1D": 86_400_000 }[timeframe];
      const firstCandleAt = Math.ceil(item.generatedAt.getTime() / interval) * interval;
      const now = firstCandleAt + interval * 3;
      const result = evaluateSignalOutcome(item, snapshot(timeframe, [
        candle(firstCandleAt - interval, { high: 120, low: 90 }),
        candle(firstCandleAt),
        candle(firstCandleAt + interval),
        candle(firstCandleAt + interval * 2, { high: 120, low: 90 }),
      ], { fetchedAt: now }), now);

      expect(result?.classification).toBe("not_actionable");
      expect(result?.details["reason"]).toBe("expired_before_entry");
      expect(Date.parse(result!.sourceTimestamp!)).toBe(firstCandleAt + interval);
    },
  );

  it.each(["30M", "1H", "4H", "1D"] as const)(
    "returns ambiguous when an expiry-crossing candle touches TP for %s",
    (timeframe) => {
      const { firstCandleAt, boundaryCandleAt, expiresAt, now } = expiryBoundaryTimes(timeframe);
      const item = signal(timeframe, { expiresAt });
      const result = evaluateSignalOutcome(item, snapshot(timeframe, [
        candle(firstCandleAt, { open: 101, close: 101, low: 100, high: 102 }),
        candle(boundaryCandleAt, { open: 104, close: 108, low: 103, high: 111 }),
      ], { fetchedAt: now }), now);
      expect(result?.classification).toBe("ambiguous");
      expect(result?.terminal).toBe(true);
      expect(result?.observedPrice).toBeNull();
      expect(result?.details["reason"]).toBe("expiry_inside_candle");
      expect(result?.details["targetTouched"]).toBe("TP1");
    },
  );

  it.each(["30M", "1H", "4H", "1D"] as const)(
    "returns ambiguous when an expiry-crossing candle touches SL for %s",
    (timeframe) => {
      const { firstCandleAt, boundaryCandleAt, expiresAt, now } = expiryBoundaryTimes(timeframe);
      const item = signal(timeframe, { expiresAt });
      const result = evaluateSignalOutcome(item, snapshot(timeframe, [
        candle(firstCandleAt, { open: 101, close: 101, low: 100, high: 102 }),
        candle(boundaryCandleAt, { open: 98, close: 97, low: 94, high: 98 }),
      ], { fetchedAt: now }), now);
      expect(result?.classification).toBe("ambiguous");
      expect(result?.terminal).toBe(true);
      expect(result?.observedPrice).toBeNull();
      expect(result?.details["reason"]).toBe("expiry_inside_candle");
      expect(result?.details["stopLossTouched"]).toBe(true);
    },
  );

  it.each(["30M", "1H", "4H", "1D"] as const)(
    "returns ambiguous when an expiry-crossing candle touches entry for %s",
    (timeframe) => {
      const { firstCandleAt, boundaryCandleAt, expiresAt, now } = expiryBoundaryTimes(timeframe);
      const item = signal(timeframe, { expiresAt });
      const result = evaluateSignalOutcome(item, snapshot(timeframe, [
        candle(firstCandleAt, { open: 104, close: 105, low: 103, high: 106 }),
        candle(boundaryCandleAt, { open: 102, close: 100, low: 100, high: 104 }),
      ], { fetchedAt: now }), now);
      expect(result?.classification).toBe("ambiguous");
      expect(result?.terminal).toBe(true);
      expect(result?.observedPrice).toBeNull();
      expect(result?.details["reason"]).toBe("expiry_inside_candle");
      expect(result?.details["entryTouched"]).toBe(true);
    },
  );

  it.each(["30M", "1H", "4H", "1D"] as const)(
    "returns insufficient data when the expiry boundary candle is missing for %s",
    (timeframe) => {
      const { firstCandleAt, expiresAt, now } = expiryBoundaryTimes(timeframe);
      const item = signal(timeframe, { expiresAt });
      const result = evaluateSignalOutcome(item, snapshot(timeframe, [
        candle(firstCandleAt, { open: 101, close: 101, low: 100, high: 102 }),
      ], { fetchedAt: now }), now);
      expect(result?.classification).toBe("insufficient_data");
      expect(result?.details["reason"]).toBe("expiry_boundary_candle_unavailable");
      expect(result?.observedPrice).toBeNull();
    },
  );

  it.each(["30M", "1H", "4H", "1D"] as const)(
    "returns insufficient data when the expiry boundary candle is incomplete for %s",
    (timeframe) => {
      const { firstCandleAt, boundaryCandleAt, expiresAt, now } = expiryBoundaryTimes(timeframe);
      const item = signal(timeframe, { expiresAt });
      const result = evaluateSignalOutcome(item, snapshot(timeframe, [
        candle(firstCandleAt, { open: 101, close: 101, low: 100, high: 102 }),
        candle(boundaryCandleAt, { open: 104, close: 108, low: 99, high: 111, complete: false }),
      ], { fetchedAt: now }), now);
      expect(result?.classification).toBe("insufficient_data");
      expect(result?.terminal).toBe(true);
      expect(result?.details["reason"]).toBe("incomplete_candle");
      expect(result?.classification).not.toBe("expired");
      expect(result?.classification).not.toBe("target_reached");
      expect(result?.classification).not.toBe("stop_loss_reached");
      expect(result?.observedPrice).toBeNull();
    },
  );

  it.each(["30M", "1H", "4H", "1D"] as const)(
    "confirms expiry when the boundary candle touches no relevant level for %s",
    (timeframe) => {
      const { firstCandleAt, boundaryCandleAt, expiresAt, now } = expiryBoundaryTimes(timeframe);
      const item = signal(timeframe, { expiresAt });
      const result = evaluateSignalOutcome(item, snapshot(timeframe, [
        candle(firstCandleAt, { open: 101, close: 101, low: 100, high: 102 }),
        candle(boundaryCandleAt, { open: 104, close: 105, low: 103, high: 108 }),
      ], { fetchedAt: now }), now);
      expect(result?.classification).toBe("expired");
      expect(result?.details["reason"]).toBe("expired_without_level_touch");
      expect(result?.observedPrice).toBeNull();
    },
  );

  it("rejects non-live, stale, incomplete, and mismatched data without a price outcome", () => {
    const item = signal();
    const first = base + 30 * 60_000;
    const validCandles = [candle(first, { low: 100, high: 102 })];
    for (const [overrides, reason] of [
      [{ dataMode: "delayed" as const }, "delayed_feed"],
      [{ freshness: "stale" as const }, "stale_or_incomplete_candles"],
      [{ providerSymbol: "GBPUSD" }, "provenance_mismatch"],
    ] as const) {
      const result = evaluateSignalOutcome(
        item,
        snapshot("30M", validCandles, { ...overrides, fetchedAt: base + 31 * 60_000 }),
        base + 31 * 60_000,
      );
      expect(result?.classification).toBe("insufficient_data");
      expect(result?.observedPrice).toBeNull();
      expect(result?.details["reason"]).toBe(reason);
    }
    const incomplete = evaluateSignalOutcome(
      item,
      snapshot("30M", [candle(first, { complete: false, high: 111 })], { fetchedAt: base + 2 * 60 * 60_000 }),
      base + 2 * 60 * 60_000,
    );
    expect(incomplete?.classification).toBe("insufficient_data");
    expect(incomplete?.observedPrice).toBeNull();
  });

  it("keeps NO_TRADE out of actionable outcome classification", () => {
    const result = evaluateSignalOutcome(
      signal("1H", { decision: "NO_TRADE" }),
      null,
      base + 2 * 60 * 60_000,
    );
    expect(result?.classification).toBe("not_actionable");
    expect(result?.terminal).toBe(true);
  });
});
