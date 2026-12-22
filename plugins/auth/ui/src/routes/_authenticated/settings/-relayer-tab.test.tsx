// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoginI18nProvider } from "@/i18n/runtime";
import { RelayerTab } from "./-relayer-tab";

const harness = vi.hoisted(() => ({
  getRelayerInfo: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("everything-dev/ui/auth", () => ({
  useAuthClient: () => ({
    near: {
      getRelayerInfo: harness.getRelayerInfo,
    },
  }),
}));

vi.mock("sonner", () => ({
  toast: { success: harness.success, error: harness.error },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderRelayerTab() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <LoginI18nProvider>
        <RelayerTab />
      </LoginI18nProvider>
    </QueryClientProvider>,
  );
}

const funded = {
  enabled: true,
  accountId: "abc1234567890abc.near",
  mode: "ephemeral",
  network: "mainnet",
  balance: "100000000000000000000000",
};

describe("relayer settings panel (#1737)", () => {
  it("renders the relayer account, mode and balance", async () => {
    harness.getRelayerInfo.mockResolvedValue({ data: funded, error: null });

    renderRelayerTab();

    expect(await screen.findByTestId("settings.relayer.panel")).toBeTruthy();
    expect(screen.getByText("abc1234567890abc.near")).toBeTruthy();
    expect(screen.getByTestId("settings.relayer.balance").textContent).toContain("0.1000Ⓝ");
    expect(screen.queryByTestId("settings.relayer.underfunded")).toBeNull();
  });

  it("renders the whitelisted contracts, or the no-whitelist fallback", async () => {
    harness.getRelayerInfo.mockResolvedValue({
      data: { ...funded, whitelistedContracts: ["dev.everything.near"] },
      error: null,
    });
    renderRelayerTab();

    const contracts = await screen.findByTestId("settings.relayer.contracts");
    expect(contracts.textContent).toContain("dev.everything.near");

    cleanup();
    harness.getRelayerInfo.mockResolvedValue({ data: funded, error: null });
    renderRelayerTab();

    const fallback = await screen.findByTestId("settings.relayer.contracts");
    expect(fallback.textContent).toContain("Any contract");
  });

  it("raises the underfunded callout when the balance is low", async () => {
    harness.getRelayerInfo.mockResolvedValue({
      data: { ...funded, balance: "10000000000000000000000" },
      error: null,
    });

    renderRelayerTab();

    expect(await screen.findByTestId("settings.relayer.underfunded")).toBeTruthy();
    expect(screen.getByTestId("settings.relayer.balance").textContent).toContain("0.0100Ⓝ");
  });

  it("explains an uninitialized relayer instead of an empty panel", async () => {
    harness.getRelayerInfo.mockResolvedValue({
      data: { enabled: false, subAccountAvailable: false, error: "relayer init failed" },
      error: null,
    });

    renderRelayerTab();

    expect(await screen.findByTestId("settings.relayer.unavailable")).toBeTruthy();
    expect(screen.getByTestId("settings.relayer.unavailable").textContent).toContain(
      "relayer init failed",
    );
  });

  it("surfaces a load failure as unavailable too", async () => {
    harness.getRelayerInfo.mockResolvedValue({ data: null, error: { message: "boom" } });

    renderRelayerTab();

    expect(await screen.findByTestId("settings.relayer.unavailable")).toBeTruthy();
  });
});
