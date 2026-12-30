// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { SignalOutcomeMarketDataError } from "../src/lib/signal-outcomes/biquote-source";
import { runSignalOutcomeMonitor } from "../src/lib/signal-outcomes/monitor";
import type { SignalOutcomeRepository } from "../src/lib/signal-outcomes/repository";
import type {
  SignalOutcomeCandidate,
  SignalOutcomeEvaluation,
  SignalOutcomeMarketSnapshot,
} from "../src/lib/signal-outcomes/types";

const generated = Date.UTC(2026, 11, 30, 10, 5);
const now = Date.UTC(2026, 11, 30, 11, 20);

function signal(id = "11111111-1111-4111-8111-111111111111"): SignalOutcomeCandidate {
  return {
    id,
    userId: "22222222-2222-4222-8222-222222222222",
    instrument: "EURUSD",
    providerSymbol: "EURUSD",
    providerExchange: null,
    providerId: "biquote",
    decision: "BUY",
    status: "valid",
    setupTimeframe: "30M",
    generatedAt: new Date(generated),
    dataMode: "live",
    freshness: "fresh",
    quoteTimestamp: new Date(generated),
    sourceTimeframes: ["30M", "1H", "4H", "1D"].map((timeframe) => ({
      timeframe: timeframe as SignalOutcomeCandidate["setupTimeframe"],
      latestCandleTimestamp: generated,
      candleCount: 50,
      dataStatus: "available" as const,
    })),
    referencePrice: 100,
    entryPrice: 100,
    entryLow: 99,
    entryHigh: 101,
    stopLoss: 95,
    targets: [{ label: "TP1", price: 110, riskReward: 2 }],
    confluenceScore: 80,
    confidenceExplanation: "Fresh live Biquote signal.",
    expiresAt: Date.UTC(2026, 11, 30, 14),
  };
}

function snapshot(): SignalOutcomeMarketSnapshot {
  return {
    providerId: "biquote",
    providerSymbol: "EURUSD",
    timeframe: "30M",
    dataMode: "live",
    freshness: "fresh",
    fetchedAt: now,
    candles: [{
      timestamp: Date.UTC(2026, 11, 30, 10, 30),
      open: 100,
      high: 102,
      low: 99,
      close: 101,
      complete: true,
    }],
  };
}

function repository(signals: SignalOutcomeCandidate[]) {
  const evaluations: Array<{ signal: SignalOutcomeCandidate; evaluation: SignalOutcomeEvaluation }> = [];
  const latest = new Map<string, any>();
  const repo = {
    listMonitoringPage: vi.fn(async () => ({ signals, nextCursor: null })),
    getLatest: vi.fn(async (_userId: string, signalId: string) => latest.get(signalId) ?? null),
    appendEvent: vi.fn(async (item: SignalOutcomeCandidate, evaluation: SignalOutcomeEvaluation) => {
      evaluations.push({ signal: item, evaluation });
      const event = {
        classification: evaluation.classification,
        terminal: evaluation.terminal,
        sourceTimestamp: evaluation.sourceTimestamp ? new Date(evaluation.sourceTimestamp) : null,
        details: evaluation.details,
      };
      latest.set(item.id, event);
      return event;
    }),
  } as unknown as SignalOutcomeRepository;
  return { repo, evaluations, latest };
}

describe("manual signal outcome monitor", () => {
  it("isolates failures per record and continues processing later signals", async () => {
    const first = signal();
    const second = signal("33333333-3333-4333-8333-333333333333");
    const state = repository([first, second]);
    (state.repo.getLatest as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error("one row read failed"));
    const source = { observe: vi.fn(async () => snapshot()) };

    const result = await runSignalOutcomeMonitor(state.repo, source, { now: () => now });

    expect(result).toMatchObject({ scanned: 2, recordFailures: 1, appended: 1 });
    expect(source.observe).toHaveBeenCalledTimes(1);
    expect(state.evaluations[0]?.evaluation.classification).toBe("monitoring");
  });

  it("records provider outages separately from invalid provider data", async () => {
    const outageState = repository([signal()]);
    const outage = await runSignalOutcomeMonitor(
      outageState.repo,
      { observe: vi.fn(async () => { throw new Error("network unavailable"); }) },
      { now: () => now },
    );
    expect(outage.providerFailures).toBe(1);
    expect(outageState.evaluations[0]?.evaluation.classification).toBe("provider_unavailable");
    expect(outageState.evaluations[0]?.evaluation.observedPrice).toBeNull();

    const invalidState = repository([signal()]);
    const invalid = await runSignalOutcomeMonitor(
      invalidState.repo,
      { observe: vi.fn(async () => {
        throw new SignalOutcomeMarketDataError("invalid_data", "bad provenance");
      }) },
      { now: () => now },
    );
    expect(invalid.invalidDataFailures).toBe(1);
    expect(invalidState.evaluations[0]?.evaluation.classification).toBe("insufficient_data");
    expect(invalidState.evaluations[0]?.evaluation.details["reason"]).toBe("invalid_provider_data");
    expect(invalidState.evaluations[0]?.evaluation.observedPrice).toBeNull();
  });
});
