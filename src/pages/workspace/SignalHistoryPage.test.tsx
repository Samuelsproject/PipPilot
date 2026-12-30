import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignalHistoryPage } from "./SignalHistoryPage";

const testState = vi.hoisted(() => ({
  history: {} as any,
  latest: {} as any,
  stats: {} as any,
  events: {} as any,
}));

vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "member-1" },
    session: { user: { id: "member-1" }, access_token: "test-session-token" },
    isApproved: true,
  }),
}));
vi.mock("../../lib/signal-history/query", () => ({
  useSignalHistory: () => testState.history,
}));
vi.mock("../../lib/signal-outcomes/query", () => ({
  useSignalOutcomeEvents: () => testState.events,
  useSignalOutcomeLatest: () => testState.latest,
  useSignalOutcomeStats: () => testState.stats,
}));

describe("SignalHistoryPage", () => {
  beforeEach(() => {
    testState.history = {
      data: { records: [], limit: 25, nextCursor: null },
      isLoading: false,
      isSuccess: true,
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
    };
    testState.latest = { data: undefined, isLoading: false, isError: false };
    testState.stats = { data: undefined };
    testState.events = {
      data: { events: [], limit: 5, nextCursor: null },
      isLoading: false,
      isError: false,
    };
  });
  afterEach(() => cleanup());

  it("shows a database-backed empty state without fabricated signals", () => {
    render(<SignalHistoryPage />);

    expect(screen.getByTestId("signal-history-empty-state")).toBeTruthy();
    expect(screen.getByText("No saved signals yet")).toBeTruthy();
    expect(screen.getByText(/no sample records are used/i)).toBeTruthy();
    expect(screen.queryByText(/SIG-83[3-9]|SIG-84[0-2]/)).toBeNull();
    expect(screen.queryByText(/sample platform signals/i)).toBeNull();
  });

  it("renders a genuine persisted record and its latest theoretical outcome", () => {
    testState.history = {
      data: {
        records: [{
          id: "11111111-1111-4111-8111-111111111111",
          instrument: "XAUUSD",
          providerSymbol: "XAUUSD",
          providerExchange: null,
          providerId: "biquote",
          decision: "BUY",
          status: "valid",
          setupTimeframe: "1H",
          generatedAt: "2026-12-30T10:00:00.000Z",
          dataMode: "live",
          freshness: "fresh",
          quoteTimestamp: "2026-12-30T10:00:00.000Z",
          sourceTimeframes: [
            { timeframe: "30M", latestCandleTimestamp: 100, candleCount: 50, dataStatus: "available" },
            { timeframe: "1H", latestCandleTimestamp: 100, candleCount: 50, dataStatus: "available" },
            { timeframe: "4H", latestCandleTimestamp: 100, candleCount: 50, dataStatus: "available" },
            { timeframe: "1D", latestCandleTimestamp: 100, candleCount: 50, dataStatus: "available" },
          ],
          referencePrice: 2000,
          entryPrice: 2000,
          entryLow: 1999,
          entryHigh: 2001,
          stopLoss: 1990,
          targets: [{ label: "TP1", price: 2010, riskReward: 1 }],
          confluenceScore: 80,
          confidenceExplanation: "Test fixture: genuine persisted signal shape.",
        }],
        limit: 25,
        nextCursor: null,
      },
      isLoading: false,
      isSuccess: true,
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
    };
    testState.latest = {
      data: {
        records: [{
          signalId: "11111111-1111-4111-8111-111111111111",
          theoreticalStatus: "target_reached",
          event: {
            id: "22222222-2222-4222-8222-222222222222",
            signalId: "11111111-1111-4111-8111-111111111111",
            instrument: "XAUUSD",
            providerId: "biquote",
            providerSymbol: "XAUUSD",
            timeframe: "1H",
            sourceTimestamp: "2026-12-30T11:00:00.000Z",
            observedAt: "2026-12-30T12:00:00.000Z",
            recordedAt: "2026-12-30T12:01:00.000Z",
            evaluatedAt: "2026-12-30T12:01:00.000Z",
            observedPrice: 2011,
            candleHigh: 2012,
            candleLow: 2000,
            candleComplete: true,
            dataMode: "live",
            freshness: "fresh",
            evaluationRule: "ohlc-level-touch-v1",
            classification: "target_reached",
            terminal: true,
            summary: "A complete Biquote candle touched TP1.",
            details: {},
          },
        }],
      },
      isLoading: false,
      isError: false,
    };
    testState.events = {
      data: {
        events: [{
          id: "33333333-3333-4333-8333-333333333333",
          signalId: "11111111-1111-4111-8111-111111111111",
          instrument: "XAUUSD",
          providerId: "biquote",
          providerSymbol: "XAUUSD",
          timeframe: "1H",
          sourceTimestamp: "2026-12-30T11:00:00.000Z",
          observedAt: "2026-12-30T12:00:00.000Z",
          recordedAt: "2026-12-30T12:01:00.000Z",
          evaluatedAt: "2026-12-30T12:01:00.000Z",
          observedPrice: 2011,
          candleHigh: 2012,
          candleLow: 2000,
          candleComplete: true,
          dataMode: "live",
          freshness: "fresh",
          evaluationRule: "ohlc-level-touch-v1",
          classification: "target_reached",
          terminal: true,
          summary: "A complete Biquote candle touched TP1.",
          details: {},
        }],
        limit: 5,
        nextCursor: null,
      },
      isLoading: false,
      isError: false,
    };

    render(<SignalHistoryPage />);

    expect(screen.getByTestId("signal-history-records")).toBeTruthy();
    expect(screen.getByText(/XAUUSD · BUY/)).toBeTruthy();
    expect(screen.getByText("Target reached (theoretical)")).toBeTruthy();
    expect(screen.getByText(/Broker execution outcome: unavailable/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "View outcome observations" }));
    expect(screen.getByText("A complete Biquote candle touched TP1.")).toBeTruthy();
  });

  it("distinguishes an unavailable ledger from an empty ledger", () => {
    testState.history = {
      data: undefined,
      isLoading: false,
      isSuccess: false,
      isError: true,
      isFetching: false,
      refetch: vi.fn(),
    };
    render(<SignalHistoryPage />);
    expect(screen.getByTestId("signal-history-unavailable-state")).toBeTruthy();
    expect(screen.queryByTestId("signal-history-empty-state")).toBeNull();
  });
});
