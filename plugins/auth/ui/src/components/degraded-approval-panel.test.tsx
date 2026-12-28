// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LoginI18nProvider } from "@/i18n/runtime";
import { DegradedApprovalPanel, type DelegateKeyFailure } from "./degraded-approval-panel";

afterEach(() => {
  cleanup();
});

function renderPanel(failure: DelegateKeyFailure) {
  return render(
    <LoginI18nProvider>
      <DegradedApprovalPanel failure={failure} />
    </LoginI18nProvider>,
  );
}

describe("degraded approval panel (#1736)", () => {
  it("shows the reason, the relayer facts, and the fix path", () => {
    renderPanel({
      message: "Relayer underfunded",
      detail: "account does not have enough balance",
      relayer: {
        accountId: "abc1234567890abc.near",
        mode: "ephemeral",
        balance: "10000000000000000000000",
        network: "mainnet",
      },
    });

    expect(screen.getByTestId("device.degraded-heading").textContent).toContain(
      "Approved without the publish key",
    );
    expect(screen.getByTestId("device.degraded-error").textContent).toContain(
      "Relayer underfunded",
    );
    expect(screen.getByTestId("device.degraded-error.detail").textContent).toContain(
      "account does not have enough balance",
    );
    expect(screen.getByTestId("device.degraded-relayer").textContent).toContain(
      "abc1234567890abc.near",
    );
    expect(screen.getByTestId("device.degraded-relayer").textContent).toContain("0.0100Ⓝ");
    expect(screen.getByTestId("device.degraded-next").textContent).toContain("bos login");
  });

  it("omits the relayer box when the site reported none", () => {
    renderPanel({ message: "wallet rejected the key", detail: null, relayer: null });

    expect(screen.getByTestId("device.degraded-heading")).toBeTruthy();
    expect(screen.queryByTestId("device.degraded-relayer")).toBeNull();
    expect(screen.getByTestId("device.degraded-next")).toBeTruthy();
  });
});
