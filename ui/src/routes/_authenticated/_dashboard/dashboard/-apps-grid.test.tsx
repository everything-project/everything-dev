// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppsGrid } from "./-apps-grid";

const harness = vi.hoisted(() => ({
  apiClient: {
    registry: { getRegistryAppsByAccount: vi.fn() },
  },
  auth: { custody: { balance: vi.fn() } },
  nearAccountId: "owner.near",
  clipboardWrite: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/app", () => ({
  useApiClient: () => harness.apiClient,
  useAuthClient: () => harness.auth,
}));

Object.defineProperty(navigator, "clipboard", {
  value: { writeText: harness.clipboardWrite },
  configurable: true,
});

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    search,
    children,
    ...rest
  }: { to: string; search?: unknown; children: ReactNode } & Record<string, unknown>) => (
    <a href={`${to}?${JSON.stringify(search ?? {})}`} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/use-near-account", () => ({
  useNearAccount: () => harness.nearAccountId,
}));

const appFixture = (overrides: Record<string, unknown> = {}) => ({
  accountId: "owner.near",
  gatewayId: "myapp.everything.dev",
  canonicalKey: "apps/owner.near/myapp.everything.dev",
  canonicalConfigUrl:
    "https://registry.example/apps/owner.near/myapp.everything.dev/bos.config.json",
  domain: "myapp.everything.dev",
  openUrl: "https://myapp.everything.dev",
  status: "ready",
  metadata: { title: "My App", description: "A tiny app", updatedAt: null },
  ...overrides,
});

const renderGrid = (): void => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <AppsGrid />
    </QueryClientProvider>,
  );
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the dashboard apps grid", () => {
  it("renders one card per published app with open, fund, and manage-deploys actions", async () => {
    harness.apiClient.registry.getRegistryAppsByAccount.mockResolvedValue({
      data: [
        appFixture(),
        appFixture({ gatewayId: "other.everything.dev", status: "invalid", metadata: null }),
      ],
      meta: { total: 2, hasMore: false, nextCursor: null },
    });

    renderGrid();

    const cards = await screen.findAllByTestId("apps-grid.card");
    expect(cards).toHaveLength(2);
    expect(screen.getByText("My App")).toBeDefined();
    expect(screen.getByText("other.everything.dev")).toBeDefined();

    const fundLinks = screen.getAllByTestId("apps-grid.fund");
    expect(fundLinks[0]?.getAttribute("href")).toBe(
      "https://app.outlayer.ai/wallet/fund?to=owner.near&token=near",
    );
    const manageLinks = screen.getAllByTestId("apps-grid.manage");
    expect(manageLinks[0]?.getAttribute("href")).toContain("/dashboard/deploys");
    expect(manageLinks[0]?.getAttribute("href")).toContain("owner.near");
    expect(screen.getByText("Invalid")).toBeDefined();
  });

  it("offers the start-app path when the account has no published apps", async () => {
    harness.apiClient.registry.getRegistryAppsByAccount.mockResolvedValue({
      data: [],
      meta: { total: 0, hasMore: false, nextCursor: null },
    });

    renderGrid();

    const empty = await screen.findByTestId("apps-grid.empty");
    expect(empty).toBeDefined();
    expect(screen.getByText("No apps yet")).toBeDefined();
    expect(screen.getByTestId("apps-grid.empty.start")).toBeDefined();
  });

  it("shows the custody deploy wallet with a copy affordance and a funded badge", async () => {
    harness.apiClient.registry.getRegistryAppsByAccount.mockResolvedValue({
      data: [appFixture()],
      meta: { total: 1, hasMore: false, nextCursor: null },
    });
    harness.auth.custody.balance.mockResolvedValue({
      data: {
        registered: true,
        network: "mainnet",
        nearAccountId: "owner.near",
        ok: true,
        unreachable: false,
        fundUrl: "https://app.outlayer.ai/wallet/fund?to=owner.near&token=near",
      },
      error: null,
    });

    renderGrid();

    const strip = await screen.findByTestId("apps-grid.custody");
    expect(strip).toBeDefined();
    expect(screen.getByText("owner.near")).toBeDefined();
    expect(screen.getByText("funded")).toBeDefined();

    fireEvent.click(screen.getByTestId("apps-grid.custody.copy"));
    await waitFor(() => expect(harness.clipboardWrite).toHaveBeenCalledWith("owner.near"));
  });

  it("flags the wallet as needing funding when the balance is below the minimum", async () => {
    harness.apiClient.registry.getRegistryAppsByAccount.mockResolvedValue({
      data: [appFixture()],
      meta: { total: 1, hasMore: false, nextCursor: null },
    });
    harness.auth.custody.balance.mockResolvedValue({
      data: {
        registered: true,
        network: "mainnet",
        nearAccountId: "owner.near",
        ok: false,
        unreachable: false,
        fundUrl: "https://app.outlayer.ai/wallet/fund?to=owner.near&token=near",
      },
      error: null,
    });

    renderGrid();

    expect(await screen.findByText("needs funding")).toBeDefined();
    expect(screen.getByTestId("apps-grid.custody.fund").getAttribute("href")).toBe(
      "https://app.outlayer.ai/wallet/fund?to=owner.near&token=near",
    );
  });

  it("no custody strip when the session user has no registered wallet", async () => {
    harness.apiClient.registry.getRegistryAppsByAccount.mockResolvedValue({
      data: [appFixture()],
      meta: { total: 1, hasMore: false, nextCursor: null },
    });
    harness.auth.custody.balance.mockResolvedValue({
      data: { registered: false, network: "mainnet" },
      error: null,
    });

    renderGrid();

    await screen.findByTestId("apps-grid.card");
    expect(screen.queryByTestId("apps-grid.custody")).toBeNull();
  });
});
