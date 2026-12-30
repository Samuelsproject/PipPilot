// @vitest-environment node
import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createWorkspaceRouter } from "../src/routes/workspace";
import { analyzeTrading } from "../src/lib/trading-analysis";

const USER_ID = "22222222-2222-4222-8222-222222222222";
const NOW = Date.UTC(2026, 11, 30, 10);

function activeMemberClient(userId = USER_ID) {
  return {
    auth: {
      getUser: vi.fn(async () => ({
        error: null,
        data: {
          user: {
            id: userId,
            email_confirmed_at: "2026-01-01T00:00:00.000Z",
            app_metadata: { membership_status: "active" },
          },
        },
      })),
    },
  };
}

function testApp({
  member = true,
  ledger = {},
  outcomes = {},
  limits = {},
  marketDataService = {},
}: {
  member?: boolean;
  ledger?: Record<string, unknown>;
  outcomes?: Record<string, unknown>;
  limits?: { outcomes?: number; signalHistory?: number };
  marketDataService?: Record<string, unknown>;
} = {}) {
  const client = activeMemberClient();
  const ledgerRepository = {
    list: vi.fn(async () => ({ records: [], nextCursor: null })),
    ...ledger,
  };
  const outcomeRepository = {
    getStats: vi.fn(async () => ({
      evaluatedCount: 0,
      targetReachedCount: 0,
      stopLossReachedCount: 0,
      targetReachedRate: null,
      denominator: 0,
      noTradeExcludedCount: 0,
      notActionableExcludedCount: 0,
      ambiguousExcludedCount: 0,
      insufficientDataExcludedCount: 0,
      expiredExcludedCount: 0,
      metricName: "theoretical_target_reached_rate",
      executionDataAvailable: false,
      disclaimer: "Theoretical only.",
    })),
    ...outcomes,
  };
  const app = express();
  app.use(express.json());
  app.use(createWorkspaceRouter(
    member ? (() => client as any) : (() => { throw new Error("should not be called without auth"); }),
    marketDataService as any,
    {} as any,
    ledgerRepository as any,
    outcomeRepository as any,
    limits,
  ));
  return { app, ledgerRepository, outcomeRepository };
}

describe("authenticated Signal History routes", () => {
  it("returns only the authenticated member's paginated records", async () => {
    const state = testApp();
    const response = await request(state.app)
      .get("/workspace/signals?limit=10")
      .set("Authorization", "Bearer member-token");
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toEqual({ records: [], limit: 10, nextCursor: null });
    expect(state.ledgerRepository.list).toHaveBeenCalledWith(
      USER_ID,
      { limit: 10 },
    );
  });

  it("rejects unauthenticated signal history before returning records", async () => {
    const state = testApp({ member: true });
    const response = await request(state.app).get("/workspace/signals");
    expect(response.status).toBe(401);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body.code).toBe("AUTH_REQUIRED");
    expect(state.ledgerRepository.list).not.toHaveBeenCalled();
  });

  it("shares a per-member limit across outcome endpoints", async () => {
    const state = testApp({ limits: { outcomes: 1 } });
    const first = await request(state.app)
      .get("/workspace/signal-outcomes/stats")
      .set("Authorization", "Bearer member-token");
    const second = await request(state.app)
      .get("/workspace/signal-outcomes/latest?signalIds=11111111-1111-4111-8111-111111111111")
      .set("Authorization", "Bearer member-token");
    expect(first.status).toBe(200);
    expect(first.headers["cache-control"]).toBe("no-store");
    expect(second.status).toBe(429);
    expect(second.headers["cache-control"]).toBe("no-store");
    expect(second.body.code).toBe("REQUEST_RATE_LIMITED");
  });

  it("sets no-store on every member signal and outcome endpoint before authentication errors", async () => {
    const { app } = testApp({ member: false });
    const signalId = "11111111-1111-4111-8111-111111111111";
    const eventId = "33333333-3333-4333-8333-333333333333";
    const paths = [
      "/workspace/signals",
      `/workspace/signal-outcomes/events?signalId=${signalId}`,
      `/workspace/signal-outcomes/latest?signalIds=${signalId}`,
      `/workspace/signal-outcomes/event?signalId=${signalId}&eventId=${eventId}`,
      "/workspace/signal-outcomes/stats",
    ];

    for (const path of paths) {
      const response = await request(app).get(path);
      expect(response.status, path).toBe(401);
      expect(response.headers["cache-control"], path).toBe("no-store");
    }
  });

  it("does not reveal outcome records when the requested signal is not owned", async () => {
    const getSignals = vi.fn(async () => null);
    const getLatestMany = vi.fn();
    const state = testApp({
      outcomes: { getSignals, getLatestMany },
    });
    const response = await request(state.app)
      .get("/workspace/signal-outcomes/latest?signalIds=11111111-1111-4111-8111-111111111111")
      .set("Authorization", "Bearer member-token");
    expect(response.status).toBe(404);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body.code).toBe("SIGNAL_NOT_FOUND");
    expect(getSignals).toHaveBeenCalledWith(USER_ID, ["11111111-1111-4111-8111-111111111111"]);
    expect(getLatestMany).not.toHaveBeenCalled();
  });

  it("keeps Twelve Data analysis outside the Biquote-only ledger", async () => {
    const analysis = analyzeTrading({
      symbol: "XAUUSD",
      timeframes: { "30M": [], "1H": [], "4H": [], "1D": [] },
    }, NOW);
    const result = {
      providerId: "twelvedata",
      providerName: "Twelve Data",
      providerSymbol: "XAU/USD",
      providerExchange: null,
      dataMode: "unavailable",
      freshness: "unavailable",
      quote: null,
      lastSuccessfulUpdateAt: null,
      warnings: [],
      sourceTimeframes: (["1D", "4H", "1H", "30M"] as const).map((timeframe) => ({
        timeframe,
        latestCandleTimestamp: null,
        candleCount: 0,
        dataStatus: "missing",
      })),
      analysis: {
        ...analysis,
        dataSource: "unavailable",
        analysisTimestamp: NOW,
        currentPrice: null,
        marketFreshness: "unavailable",
      },
    };
    const findByRequestId = vi.fn();
    const saveAnalysis = vi.fn();
    const state = testApp({
      marketDataService: {
        getStatus: () => ({ providerId: "twelvedata" }),
        analyze: vi.fn(async () => result),
      },
      ledger: { findByRequestId, saveAnalysis },
    });
    const response = await request(state.app)
      .post("/workspace/market-data/analyze")
      .set("Authorization", "Bearer member-token")
      .send({ symbol: "XAUUSD", analysisRequestId: "44444444-4444-4444-8444-444444444444" });
    expect(response.status).toBe(200);
    expect(response.body.providerId).toBe("twelvedata");
    expect(response.body.historyPersistence).toMatchObject({
      status: "not_applicable",
      reason: "provider_not_eligible",
    });
    expect(findByRequestId).not.toHaveBeenCalled();
    expect(saveAnalysis).not.toHaveBeenCalled();
  });
});
