import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { useAuthMock, useSignalHistoryMock } = vi.hoisted(() => ({
  useAuthMock: vi.fn(),
  useSignalHistoryMock: vi.fn(),
}));

vi.mock("../../context/AuthContext", () => ({
  useAuth: useAuthMock,
}));
vi.mock("../../lib/signal-history/query", () => ({
  useSignalHistory: useSignalHistoryMock,
}));
vi.mock("../../components/MarketSnapshot", () => ({
  MemberSnapshot: () => null,
}));

import { WorkspaceDashboardPage } from "./WorkspaceDashboardPage";

describe("WorkspaceDashboardPage signal history summary", () => {
  afterEach(() => cleanup());

  it("shows an honest membership-gated empty state instead of fabricated recent signals", () => {
    useSignalHistoryMock.mockReturnValue({
      data: { records: [], limit: 10, nextCursor: null },
      isLoading: false,
      isError: false,
    });
    useAuthMock.mockReturnValue({
      user: null,
      session: null,
      emailVerified: false,
      membershipStatus: "pending",
      membershipAccessVerified: false,
      membershipAccessLoading: false,
      membershipAccessError: null,
      userRole: "member",
      isApproved: false,
    });

    render(<WorkspaceDashboardPage onNavigate={vi.fn()} />);

    expect(screen.getByTestId("dashboard-signal-history-empty-state")).toBeTruthy();
    expect(screen.getByText(/approved membership is required to view saved signals/i)).toBeTruthy();
    expect(screen.queryByText(/SIG-83[3-9]|SIG-84[0-2]/)).toBeNull();
    expect(screen.queryByText(/sample shared platform feed/i)).toBeNull();
  });

  it("renders only the authenticated member's persisted signal records", () => {
    useSignalHistoryMock.mockReturnValue({
      data: {
        records: [{
          id: "11111111-1111-4111-8111-111111111111",
          instrument: "XAUUSD",
          providerSymbol: "XAUUSD",
          providerExchange: null,
          providerId: "biquote",
          decision: "SELL",
          status: "valid",
          setupTimeframe: "4H",
          generatedAt: "2026-12-30T10:00:00.000Z",
          dataMode: "live",
          freshness: "fresh",
          quoteTimestamp: "2026-12-30T10:00:00.000Z",
          sourceTimeframes: [],
          referencePrice: 2000,
          entryPrice: 2000,
          entryLow: 1999,
          entryHigh: 2001,
          stopLoss: 2010,
          targets: [],
          confluenceScore: 80,
          confidenceExplanation: "test fixture",
        }],
        limit: 10,
        nextCursor: null,
      },
      isLoading: false,
      isError: false,
    });
    useAuthMock.mockReturnValue({
      user: { id: "member-1" },
      session: { user: { id: "member-1" }, access_token: "test-token" },
      emailVerified: true,
      membershipStatus: "approved",
      membershipAccessVerified: true,
      membershipAccessLoading: false,
      membershipAccessError: null,
      userRole: "member",
      isApproved: true,
    });

    render(<WorkspaceDashboardPage onNavigate={vi.fn()} />);
    expect(screen.getByTestId("dashboard-signals-list")).toBeTruthy();
    expect(screen.getByText("XAUUSD")).toBeTruthy();
    expect(screen.getByText("SELL")).toBeTruthy();
    expect(screen.queryByText(/SIG-83[3-9]|SIG-84[0-2]/)).toBeNull();
  });
});
