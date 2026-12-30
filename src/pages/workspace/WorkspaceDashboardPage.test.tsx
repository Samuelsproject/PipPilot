import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { useAuthMock } = vi.hoisted(() => ({
  useAuthMock: vi.fn(),
}));

vi.mock("../../context/AuthContext", () => ({
  useAuth: useAuthMock,
}));

import { WorkspaceDashboardPage } from "./WorkspaceDashboardPage";

describe("WorkspaceDashboardPage signal history summary", () => {
  afterEach(() => cleanup());

  it("shows an honest empty state instead of fabricated recent signals", () => {
    useAuthMock.mockReturnValue({
      user: null,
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
    expect(screen.getByText(/no saved signal records are available yet/i)).toBeTruthy();
    expect(screen.queryByText(/SIG-83[3-9]|SIG-84[0-2]/)).toBeNull();
    expect(screen.queryByText(/sample shared platform feed/i)).toBeNull();
  });
});
