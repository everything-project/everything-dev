import { useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import type {
  ComposedRoute,
  GeneratedCompositionMap,
} from "../services/codegen/composition-map-schema";
import type { ClientRuntimeConfig } from "../types";

type WidenPrimitive<T> = T extends string ? string : T;

type ArtifactView<T> = {
  [K in keyof T]: T[K] extends (infer element)[]
    ? element extends object
      ? ArtifactView<element>[]
      : WidenPrimitive<element>[]
    : WidenPrimitive<T[K]>;
};

type ArtifactRoute = Pick<
  ArtifactView<ComposedRoute>,
  "id" | "path" | "parentId" | "mount" | "owner" | "type"
> & { segment?: string | null };

export type CompositionMapData = Partial<
  Omit<ArtifactView<GeneratedCompositionMap>, "routes"> & { routes?: ArtifactRoute[] }
>;
export type RuntimeWindowConfig = Partial<ClientRuntimeConfig>;

export interface VersionPayload {
  deploymentDigest?: string;
  bootId?: string;
  startedAt?: string;
  pointerDigest?: string;
  remotes?: Record<string, string>;
  restartRequired?: string[];
  pendingRestart?: string[];
  build?: {
    frameworkVersion?: string;
    everyPluginVersion?: string;
    gitSha?: string;
    image?: string;
  };
}

export interface HealthPayload {
  status?: string;
  restartRequired?: string[];
  pendingRestart?: string[];
  failures?: string[];
  warnings?: string[];
  devAdopt?: { generations?: Record<string, string> };
}

export type WindowStatus = "ok" | "pending" | "restart" | "unknown";

export function deriveWindowStatus(version: VersionPayload | null): WindowStatus {
  if (!version) return "unknown";
  if (version.restartRequired?.length) return "restart";
  if (version.pendingRestart?.length) return "pending";
  if (version.pointerDigest && version.deploymentDigest) {
    return version.pointerDigest === version.deploymentDigest ? "ok" : "pending";
  }
  return "unknown";
}

export function useHostEndpoint<T>(path: string, intervalMs?: number): T | null {
  const [data, setData] = useState<T | null>(null);
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const load = () => {
      try {
        fetch(path, { signal: controller.signal })
          .then((res) =>
            res.ok ? (res.json() as Promise<T>) : Promise.reject(new Error(String(res.status))),
          )
          .then((payload) => {
            if (!cancelled) setData(payload);
          })
          .catch(() => {});
      } catch {
        if (!cancelled) setData(null);
      }
    };
    load();
    if (!intervalMs)
      return () => {
        cancelled = true;
        controller.abort();
      };
    const timer = setInterval(load, intervalMs);
    return () => {
      cancelled = true;
      controller.abort();
      clearInterval(timer);
    };
  }, [path, intervalMs]);
  return data;
}

export interface RouteOwnership {
  owner: string;
  mount: string;
  path: string;
}

const segmentMatches = (routeSegment: string, pathSegment: string): boolean =>
  routeSegment === pathSegment || routeSegment.startsWith("$");

export function matchRouteOwner(
  pathname: string,
  routes: NonNullable<CompositionMapData["routes"]>,
): RouteOwnership | null {
  const segments = pathname.split("/").filter(Boolean);
  let literal: RouteOwnership | null = null;
  let parameterized: RouteOwnership | null = null;
  for (const route of routes) {
    if (!route.path) continue;
    const routeSegments = route.path.split("/").filter(Boolean);
    if (routeSegments.length !== segments.length) continue;
    if (!routeSegments.every((segment, index) => segmentMatches(segment, segments[index]!))) {
      continue;
    }
    const ownership = { owner: route.owner, mount: route.mount, path: route.path };
    if (routeSegments.every((segment) => !segment.startsWith("$"))) literal ??= ownership;
    else parameterized ??= ownership;
  }
  return literal ?? parameterized;
}

export const shortDigest = (digest: string): string =>
  digest.length > 12 ? `${digest.slice(0, 12)}…` : digest;

function RuntimeRow({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate font-mono text-xs" data-testid={testId}>
        {value}
      </span>
    </div>
  );
}

function SectionLabel({ children }: { children: string }) {
  return (
    <span className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
      {children}
    </span>
  );
}

function Card({
  label,
  children,
  testId,
}: {
  label: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <div className="rounded-xl border border-border/60 bg-card/40 p-3" data-testid={testId}>
      <SectionLabel>{label}</SectionLabel>
      <div className="mt-2 flex flex-col gap-1.5">{children}</div>
    </div>
  );
}

const PILL_TONES = {
  muted: "bg-muted text-muted-foreground",
  info: "bg-info-muted text-info-muted-foreground",
  success: "bg-success-muted text-success-muted-foreground",
  warning: "bg-warning-muted text-warning-muted-foreground",
} as const;

function Pill({
  tone = "muted",
  children,
}: {
  tone?: keyof typeof PILL_TONES;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-sm px-1.5 py-px text-xs font-medium ${PILL_TONES[tone]}`}
    >
      {children}
    </span>
  );
}

function CopyButton({ value, testId }: { value: string; testId: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          if (timerRef.current !== null) window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => setCopied(false), 1500);
        } catch {
          setCopied(false);
        }
      }}
      className="rounded-md border border-border/60 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

const STATUS_LABEL: Record<WindowStatus, string> = {
  ok: "Serving",
  pending: "Pending restart",
  restart: "Restart required",
  unknown: "Status unknown",
};

const STATUS_DOT: Record<WindowStatus, string> = {
  ok: "bg-success",
  pending: "bg-warning",
  restart: "bg-destructive",
  unknown: "bg-muted-foreground/50",
};

const TABS = [
  { id: "summary", label: "Summary" },
  { id: "manifest", label: "Manifest" },
  { id: "config", label: "Config" },
  { id: "modules", label: "Modules" },
  { id: "routes", label: "Routes" },
] as const;

export type InspectorTab = (typeof TABS)[number]["id"];

export interface InspectorProps {
  runtimeConfig?: RuntimeWindowConfig;
  compositionMap?: CompositionMapData;
  status: WindowStatus;
  version: VersionPayload | null;
  composed?: readonly { key: string; name?: string }[];
  onClose: () => void;
}

export function Inspector({
  runtimeConfig,
  compositionMap,
  status,
  version,
  composed,
  onClose,
}: InspectorProps) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const health = useHostEndpoint<HealthPayload>("/health");
  const [tab, setTab] = useState<InspectorTab>("summary");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const ownership = matchRouteOwner(pathname, compositionMap?.routes ?? []);
  const routeCounts = new Map<string, number>();
  const routesByOwner = new Map<string, NonNullable<CompositionMapData["routes"]>>();
  for (const route of compositionMap?.routes ?? []) {
    routeCounts.set(route.owner, (routeCounts.get(route.owner) ?? 0) + 1);
    const owned = routesByOwner.get(route.owner) ?? [];
    owned.push(route);
    routesByOwner.set(route.owner, owned);
  }
  const sources = compositionMap?.sources ?? [];
  const remoteSources = sources.filter((source) => source.source === "remote");
  const repository = runtimeConfig?.repository;
  const servingDigest =
    runtimeConfig?.deploymentDigest ?? compositionMap?.lockfile?.pointerDigest ?? null;
  const drifted = compositionMap?.lockfile?.drift.length ?? 0;
  const devGenerations = Object.keys(health?.devAdopt?.generations ?? {});
  const manifestJson = JSON.stringify(compositionMap ?? {}, null, 2);
  const configJson = JSON.stringify(runtimeConfig ?? {}, null, 2);

  return (
    <section
      className="fixed inset-x-0 bottom-0 top-[var(--host-chrome-offset,0px)] z-30 flex flex-col bg-background text-foreground"
      aria-label="Runtime inspector"
      data-testid="inspect.panel"
    >
      <div className="shrink-0 border-b border-border/60">
        <div className="flex h-10 items-center gap-2 px-3">
          <span className="text-sm font-medium">Inspector</span>
          <span
            className="flex items-center gap-1.5"
            data-testid="inspect.status"
            data-status={status}
          >
            <span className={`size-2 rounded-full ${STATUS_DOT[status]}`} />
            <span className="text-xs text-muted-foreground">{STATUS_LABEL[status]}</span>
          </span>
          <span className="flex-1" />
          {version?.bootId && (
            <span
              className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground"
              data-testid="inspect.boot-id"
            >
              boot {shortDigest(version.bootId)}
            </span>
          )}
        </div>
        {(version?.restartRequired?.length || version?.pendingRestart?.length) && (
          <div
            className="border-t border-border/60 px-3 py-1.5 text-xs text-warning-foreground"
            data-testid="inspect.restart-banner"
          >
            {version?.restartRequired?.length
              ? "restartRequired — boot-frozen slots changed pin; restart to serve the adopted generation"
              : "pendingRestart — a published generation is held; restart to serve UI and backends together"}
          </div>
        )}
        <div className="flex items-center gap-0.5 px-2 pb-2" role="tablist">
          {TABS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={tab === entry.id}
              data-testid={`inspect.tab.${entry.id}`}
              onClick={() => setTab(entry.id)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                tab === entry.id
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {tab === "summary" && (
          <div className="mx-auto flex max-w-3xl flex-col gap-3" data-testid="inspect.summary">
            <Card label="Runtime">
              <RuntimeRow
                label="Runtime"
                value={runtimeConfig?.composition?.title ?? runtimeConfig?.account ?? "Unknown"}
              />
              <RuntimeRow label="Account" value={runtimeConfig?.account ?? "Unknown"} />
              {runtimeConfig?.composition?.gatewayId && (
                <RuntimeRow label="Gateway" value={runtimeConfig.composition.gatewayId} />
              )}
              {compositionMap?.extends && (
                <RuntimeRow
                  label="Lineage"
                  value={compositionMap.extends}
                  testId="inspect.summary.lineage"
                />
              )}
              <RuntimeRow
                label="Release"
                value={compositionMap?.release ?? compositionMap?.env ?? "Unknown"}
                testId="inspect.summary.release"
              />
            </Card>

            <Card label="This page">
              <RuntimeRow label="Path" value={pathname} testId="inspect.summary.path" />
              <RuntimeRow
                label="Owner"
                value={
                  ownership
                    ? `${ownership.owner} (${ownership.mount}) — ${ownership.path}`
                    : "core ui"
                }
                testId="inspect.summary.owner"
              />
            </Card>

            <Card label="Deployment">
              {servingDigest ? (
                <RuntimeRow
                  label="Deploy"
                  value={
                    drifted > 0
                      ? `${shortDigest(servingDigest)} · ${drifted} drifted`
                      : shortDigest(servingDigest)
                  }
                  testId="inspect.summary.deploy"
                />
              ) : (
                <p className="text-xs text-muted-foreground">No deployment digest available.</p>
              )}
              {version?.pointerDigest && version?.deploymentDigest && (
                <RuntimeRow
                  label="Parity"
                  value={
                    version.pointerDigest === version.deploymentDigest
                      ? "serving = pinned"
                      : "serving ≠ pinned"
                  }
                  testId="inspect.summary.parity"
                />
              )}
              {health?.status && <RuntimeRow label="Health" value={health.status} />}
            </Card>

            <Card label="Remotes">
              {(composed ?? []).length > 0 ? (
                <ul className="flex flex-col gap-1">
                  {(composed ?? []).map((remote) => (
                    <li
                      key={remote.key}
                      className="font-mono text-xs text-muted-foreground"
                      data-testid={`inspect.summary.remote.${remote.key}`}
                    >
                      {remote.key}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">No composed remotes.</p>
              )}
            </Card>

            <Card label="Sources">
              <ul className="flex flex-col gap-1">
                {sources.map((source) => {
                  const routes = source.kind === "core" ? null : (routeCounts.get(source.key) ?? 0);
                  return (
                    <li
                      key={source.key}
                      className="flex items-center justify-between gap-3"
                      data-testid={`inspect.summary.source.${source.key}`}
                    >
                      <span className="min-w-0 truncate font-mono text-xs">
                        {source.key} <span className="text-muted-foreground">({source.kind})</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {routes ? (
                          <span className="text-xs text-muted-foreground">
                            {routes} {routes === 1 ? "route" : "routes"}
                          </span>
                        ) : null}
                        <Pill tone={source.source === "remote" ? "info" : "muted"}>
                          {source.source === "remote"
                            ? `remote${source.digest ? ` · ${shortDigest(source.digest)}` : ""}`
                            : "local"}
                        </Pill>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </Card>

            <Card label="Backends">
              <ul className="flex flex-col gap-1">
                {(compositionMap?.backends ?? []).map((backend) => (
                  <li
                    key={backend.key}
                    className="flex items-center justify-between gap-3"
                    data-testid={`inspect.summary.backend.${backend.key}`}
                  >
                    <span className="min-w-0 truncate font-mono text-xs">
                      {backend.key} <span className="text-muted-foreground">({backend.kind})</span>
                    </span>
                    <Pill tone={backend.source === "remote" ? "info" : "muted"}>
                      {backend.source === "remote"
                        ? `${backend.pluginVersion ?? "unknown"} · ${shortDigest(backend.contractSha256 ?? "")}`
                        : "local"}
                    </Pill>
                  </li>
                ))}
              </ul>
            </Card>

            {(compositionMap?.content?.length ?? 0) > 0 && (
              <Card label="Content">
                <ul className="flex flex-col gap-1">
                  {(compositionMap?.content ?? []).map((content) => (
                    <li key={content.name} className="font-mono text-xs text-muted-foreground">
                      {content.name} → {content.mount} ({content.source})
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            {(compositionMap?.declined?.length ?? 0) > 0 && (
              <Card label="Declined claims" testId="inspect.summary.declined">
                <ul className="flex flex-col gap-1">
                  {(compositionMap?.declined ?? []).map((claim) => (
                    <li
                      key={claim.id + claim.owner}
                      className="font-mono text-xs text-muted-foreground"
                    >
                      {claim.owner}/{claim.id} — {claim.cause} — {claim.detail}
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            {(compositionMap?.unresolved?.length ?? 0) > 0 && (
              <Card label="Unresolved sources" testId="inspect.summary.unresolved">
                <ul className="flex flex-col gap-1">
                  {(compositionMap?.unresolved ?? []).map((unresolved) => (
                    <li key={unresolved.key} className="font-mono text-xs text-warning-foreground">
                      {unresolved.key} ({unresolved.kind}) — {unresolved.reason}
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            {devGenerations.length > 0 && (
              <Card label="Dev adopt generations" testId="inspect.summary.dev-generations">
                <ul className="flex flex-col gap-1">
                  {devGenerations.map((key) => (
                    <li key={key} className="font-mono text-xs text-muted-foreground">
                      {key} → {health?.devAdopt?.generations?.[key]}
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            {(repository || remoteSources.some((source) => source.manifestUrl)) && (
              <Card label="Links">
                <ul className="flex flex-col gap-1">
                  {repository && (
                    <li>
                      <a
                        href={repository}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs text-link underline-offset-2 hover:underline"
                        data-testid="inspect.summary.repository"
                      >
                        Repository
                      </a>
                    </li>
                  )}
                  {remoteSources
                    .filter((source) => source.manifestUrl)
                    .map((source) => (
                      <li key={source.key}>
                        <a
                          href={source.manifestUrl ?? "#"}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs text-link underline-offset-2 hover:underline"
                        >
                          {source.key} manifest
                        </a>
                      </li>
                    ))}
                </ul>
              </Card>
            )}

            {(compositionMap?.routes?.length ?? 0) === 0 && (
              <p className="text-xs text-muted-foreground">
                No composed plugin routes — the composition map lists none.
              </p>
            )}
          </div>
        )}

        {tab === "modules" && (
          <div className="mx-auto flex max-w-3xl flex-col" data-testid="inspect.modules">
            {sources.map((source) => {
              const serving = version?.remotes?.[source.key];
              const parity = (() => {
                if (source.source !== "remote") return null;
                if (source.digest && serving) return source.digest === serving ? "sync" : "drift";
                if (source.digest) return "not-serving";
                return "unknown";
              })();
              return (
                <div
                  key={source.key}
                  className="flex items-center justify-between gap-3 border-b border-border/40 py-2"
                  data-testid={`inspect.modules.${source.key}`}
                >
                  <span className="min-w-0 truncate font-mono text-xs">
                    {source.key} <span className="text-muted-foreground">({source.kind})</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="font-mono text-xs text-muted-foreground">
                      {source.digest ? shortDigest(source.digest) : "—"} →{" "}
                      {serving ? shortDigest(serving) : "—"}
                    </span>
                    {parity === "sync" && <Pill tone="success">in sync</Pill>}
                    {parity === "drift" && <Pill tone="warning">drifted</Pill>}
                    {parity === "not-serving" && <Pill tone="warning">not serving</Pill>}
                    {parity === "unknown" && <Pill tone="muted">no digest</Pill>}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {tab === "routes" && (
          <div className="mx-auto flex max-w-3xl flex-col gap-4" data-testid="inspect.routes">
            {[...routesByOwner.entries()].map(([owner, ownerRoutes]) => (
              <div key={owner} className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium">{owner}</span>
                  <Pill tone="muted">{ownerRoutes[0]?.mount}</Pill>
                  <span className="text-xs text-muted-foreground">
                    {ownerRoutes.length} {ownerRoutes.length === 1 ? "route" : "routes"}
                  </span>
                </div>
                {ownerRoutes.map((route) => {
                  const current = ownership?.path === route.path;
                  return (
                    <div
                      key={route.id}
                      className={`flex items-baseline justify-between gap-3 rounded-md px-2 py-1 font-mono text-xs ${
                        current ? "bg-brand-muted text-foreground" : "text-muted-foreground"
                      }`}
                      data-testid={`inspect.routes.${route.id}`}
                    >
                      <span className="min-w-0 truncate">
                        {route.path}
                        {current ? " · you are here" : ""}
                      </span>
                      <span className="shrink-0">{route.mount}</span>
                    </div>
                  );
                })}
              </div>
            ))}
            {(compositionMap?.routes?.length ?? 0) === 0 && (
              <p className="text-xs text-muted-foreground">No composed plugin routes.</p>
            )}
          </div>
        )}

        {tab === "manifest" && (
          <div className="mx-auto flex max-w-3xl flex-col gap-2">
            <div className="flex items-center justify-between gap-3">
              <SectionLabel>Composition map</SectionLabel>
              <CopyButton value={manifestJson} testId="inspect.copy.manifest" />
            </div>
            <pre
              className="overflow-x-auto rounded-lg border border-border/60 bg-card p-3 font-mono text-xs"
              data-testid="inspect.manifest"
            >
              {manifestJson}
            </pre>
          </div>
        )}

        {tab === "config" && (
          <div className="mx-auto flex max-w-3xl flex-col gap-2">
            <div className="flex items-center justify-between gap-3">
              <SectionLabel>Composed runtime config</SectionLabel>
              <CopyButton value={configJson} testId="inspect.copy.config" />
            </div>
            <pre
              className="overflow-x-auto rounded-lg border border-border/60 bg-card p-3 font-mono text-xs"
              data-testid="inspect.config"
            >
              {configJson}
            </pre>
          </div>
        )}
      </div>
    </section>
  );
}

export interface InspectorLiveProps {
  version: VersionPayload | null;
  health: HealthPayload | null;
  composed?: readonly { key: string; name?: string }[];
}

export function InspectorLive({ version, health, composed }: InspectorLiveProps) {
  const parity =
    version?.pointerDigest && version?.deploymentDigest
      ? version.pointerDigest === version.deploymentDigest
        ? "serving = pinned"
        : "serving ≠ pinned"
      : "unknown";
  const serving = version?.remotes ?? {};
  const composedKeys = (composed ?? []).map((remote) => remote.key);
  const remoteKeys = [...new Set([...composedKeys, ...Object.keys(serving)])];
  const devGenerations = Object.entries(health?.devAdopt?.generations ?? {});
  const restartRequired = version?.restartRequired?.length || health?.restartRequired?.length;
  const pendingRestart = version?.pendingRestart?.length || health?.pendingRestart?.length;
  const parityTone =
    parity === "serving = pinned" ? "success" : parity === "unknown" ? "muted" : "warning";

  return (
    <div className="flex flex-col gap-3" data-testid="composition-map">
      {(restartRequired || pendingRestart) && (
        <div
          className="rounded-lg border border-border/60 px-3 py-2 text-xs text-warning-foreground"
          data-testid="composition-map.restart-banner"
        >
          {restartRequired
            ? "restartRequired — boot-frozen slots changed pin; restart to serve the adopted generation"
            : "pendingRestart — a published generation is held; restart to serve UI and backends together"}
        </div>
      )}

      <Card label="Serving generation">
        <RuntimeRow
          label="Generation"
          value={version?.bootId ? shortDigest(version.bootId) : "unknown"}
          testId="composition-map.generation"
        />
        {version?.deploymentDigest && (
          <RuntimeRow
            label="Serving"
            value={shortDigest(version.deploymentDigest)}
            testId="composition-map.serving"
          />
        )}
        <div className="flex items-center justify-between gap-4">
          <span className="shrink-0 text-muted-foreground">Parity</span>
          <span
            className="flex min-w-0 items-center font-mono text-xs"
            data-testid="composition-map.parity"
          >
            <Pill tone={parityTone}>{parity}</Pill>
          </span>
        </div>
        {health?.status && (
          <RuntimeRow label="Health" value={health.status} testId="composition-map.health" />
        )}
      </Card>

      <Card label="Remotes">
        {remoteKeys.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {remoteKeys.map((slot) => (
              <li
                key={slot}
                className="flex items-center justify-between gap-3"
                data-testid={`composition-map.remote-row.${slot}`}
              >
                <span className="min-w-0 truncate font-mono text-xs">{slot}</span>
                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                  {serving[slot] ? `serving ${shortDigest(serving[slot]!)}` : "serving —"}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            No remotes in the composition or the serving pointer.
          </p>
        )}
      </Card>

      {devGenerations.length > 0 && (
        <Card label="Dev adopt generations" testId="composition-map.dev-generations">
          <ul className="flex flex-col gap-1">
            {devGenerations.map(([slot, generation]) => (
              <li
                key={slot}
                className="flex items-center justify-between gap-3 font-mono text-xs text-muted-foreground"
              >
                <span className="min-w-0 truncate">{slot}</span>
                <span className="shrink-0">{generation}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
