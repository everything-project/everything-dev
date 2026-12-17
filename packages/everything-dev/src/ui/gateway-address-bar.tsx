import { type FormEvent, useEffect, useId, useState, useSyncExternalStore } from "react";
import type { ClientRuntimeConfig } from "../types";
import {
  formatGatewayRef,
  loadRecentGatewayRefs,
  parseGatewayAddress,
  rememberGatewayRef,
} from "./gateway-address";
import { getRuntimeConfig } from "./runtime";
import { BOS_ACCOUNT_QUERY_PARAM, buildGatewayUrl } from "./tenant";

interface GatewayAddressBarProps {
  runtimeConfig?: Partial<ClientRuntimeConfig>;
}

const emptySubscribe = () => () => {};

function useClientValue<T>(clientValue: () => T, serverValue: T): T {
  return useSyncExternalStore(emptySubscribe, clientValue, () => serverValue);
}

export function GatewayAddressBar({ runtimeConfig }: GatewayAddressBarProps) {
  const windowConfig = useClientValue(() => {
    try {
      return getRuntimeConfig();
    } catch {
      return undefined;
    }
  }, undefined);
  const config = runtimeConfig ?? windowConfig;
  const listId = useId();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  const currentAccountId = config?.composition?.accountId ?? config?.account ?? null;
  const currentGatewayId = config?.composition?.gatewayId ?? null;
  const currentRef = currentAccountId ? formatGatewayRef(currentAccountId, currentGatewayId) : null;
  const recents = useClientValue(() => loadRecentGatewayRefs(), [] as string[]);

  const overrideMiss = useClientValue(() => {
    const requested = new URLSearchParams(window.location.search)
      .get(BOS_ACCOUNT_QUERY_PARAM)
      ?.trim()
      .toLowerCase();
    if (!requested) return null;
    const served = (config?.composition?.accountId ?? config?.account ?? "").toLowerCase();
    return requested === served ? null : requested;
  }, null);

  useEffect(() => {
    if (currentRef) setValue(currentRef);
  }, [currentRef]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = parseGatewayAddress(value, {
      accountId: currentAccountId,
      gatewayId: currentGatewayId,
    });
    if (!parsed) {
      setError("Enter an address like bos://account/gateway");
      return;
    }
    setError(null);

    if (parsed.url) {
      window.location.assign(parsed.url);
      return;
    }

    rememberGatewayRef(
      formatGatewayRef(
        parsed.accountId ?? currentAccountId ?? "",
        parsed.gatewayId ?? currentGatewayId ?? undefined,
      ),
    );

    if (parsed.gatewayId && parsed.gatewayId !== currentGatewayId) {
      const target = buildGatewayUrl(parsed.gatewayId);
      if (!target) {
        setError(`Cannot navigate to ${parsed.gatewayId}`);
        return;
      }
      window.location.assign(target);
      return;
    }

    if (parsed.accountId && parsed.accountId !== currentAccountId) {
      const url = new URL(window.location.href);
      url.searchParams.set(BOS_ACCOUNT_QUERY_PARAM, parsed.accountId);
      window.location.assign(`${url.pathname}${url.search}${url.hash}`);
      return;
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="relative w-full min-w-0"
      data-testid="gateway-address-bar"
    >
      <label className="sr-only" htmlFor={`${listId}-input`}>
        Gateway address
      </label>
      <input
        id={`${listId}-input`}
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          setError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") event.currentTarget.blur();
        }}
        list={listId}
        enterKeyHint="go"
        autoComplete="off"
        spellCheck={false}
        placeholder="bos://account/gateway"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${listId}-error` : undefined}
        data-testid="gateway-address-input"
        className="h-5 w-full min-w-0 rounded-sm border border-border/60 bg-muted/50 px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none"
      />
      <datalist id={listId}>
        {recents.map((ref) => (
          <option key={ref} value={ref} />
        ))}
      </datalist>
      {error || overrideMiss ? (
        <div className="absolute top-full left-0 z-50 mt-1 flex max-w-full flex-col gap-1">
          {error ? (
            <p
              id={`${listId}-error`}
              role="status"
              data-testid="gateway-address-error"
              className="max-w-full rounded-md border border-border bg-popover px-2 py-1 text-xs text-muted-foreground shadow-sm"
            >
              {error}
            </p>
          ) : null}
          {overrideMiss ? (
            <p
              role="status"
              data-testid="gateway-address-not-found"
              className="max-w-full rounded-md border border-border bg-popover px-2 py-1 text-xs text-muted-foreground shadow-sm"
            >
              Nothing published at{" "}
              <span className="font-mono text-foreground">
                {formatGatewayRef(overrideMiss, currentGatewayId ?? undefined)}
              </span>
            </p>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
