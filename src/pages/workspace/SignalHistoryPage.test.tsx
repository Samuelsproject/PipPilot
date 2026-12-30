import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SignalHistoryPage } from "./SignalHistoryPage";

describe("SignalHistoryPage", () => {
  afterEach(() => cleanup());

  it("shows an honest empty state instead of fabricated signal records", () => {
    render(<SignalHistoryPage />);

    expect(screen.getByTestId("signal-history-empty-state")).toBeTruthy();
    expect(screen.getByText("No saved signals yet")).toBeTruthy();
    expect(screen.getByText(/sample signals are not displayed/i)).toBeTruthy();
    expect(screen.queryByText(/SIG-83[3-9]|SIG-84[0-2]/)).toBeNull();
    expect(screen.queryByText(/sample platform signals/i)).toBeNull();
  });
});
