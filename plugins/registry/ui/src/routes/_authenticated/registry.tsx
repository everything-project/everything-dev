import { CheckIcon, CopyIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createColumnHelper } from "@tanstack/react-table";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { CursorPagination } from "@/components/cursor-pagination";
import { ListingCardGrid } from "@/components/listing-card";
import { type RegistryApiClient, resolveRegistryClient } from "@/lib/api";
import { formatRelative, initialsOf, truncateMiddle, useClientValue } from "@/lib/format";
import {
  REGISTRY_PAGE_SIZE,
  type RegistryBrowserFilters,
  registryAppsQueryOptions,
} from "@/lib/queries";
import {
  Avatar,
  AvatarFallback,
  Badge,
  Button,
  DataTable,
  type DataTableFeatures,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Skeleton,
} from "@/ui";

export const Route = createFileRoute("/_authenticated/registry")({
  head: () => ({
    meta: [{ title: "Registry" }],
  }),
  staticData: {
    nav: {
      label: "Registry",
      icon: "network",
      order: 80,
    },
  },
  validateSearch: (search: Record<string, unknown>): RegistryBrowserFilters => ({
    q: typeof search.q === "string" && search.q.trim() ? search.q : undefined,
    parent: typeof search.parent === "string" && search.parent.trim() ? search.parent : undefined,
    root: typeof search.root === "string" && search.root.trim() ? search.root : undefined,
    ancestor:
      typeof search.ancestor === "string" && search.ancestor.trim() ? search.ancestor : undefined,
    cursor: typeof search.cursor === "string" && search.cursor ? search.cursor : undefined,
  }),
  loaderDeps: ({ search }) => ({ search }),
  loader: async ({ context, deps }) => {
    const client = resolveRegistryClient(context);
    await context.queryClient.prefetchQuery(registryAppsQueryOptions(client, deps.search));
  },
  component: RegistryPage,
});

type RegistryAppRow = Awaited<ReturnType<RegistryApiClient["listRegistryApps"]>>["data"][number];

const columnHelper = createColumnHelper<DataTableFeatures, RegistryAppRow>();

function RegistryPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();
  const client = useMemo(() => resolveRegistryClient(router.options.context), [router]);

  const query = useQuery(registryAppsQueryOptions(client, search));
  const apps = useMemo<RegistryAppRow[]>(() => [...(query.data?.data ?? [])], [query.data]);
  const meta = query.data?.meta;

  const [cursorStack, setCursorStack] = useState<string[]>([]);
  const [pageIndex, setPageIndex] = useState(0);

  const setFilters = useCallback(
    (patch: Partial<RegistryBrowserFilters>) => {
      setCursorStack([]);
      setPageIndex(0);
      void navigate({
        search: (prev: RegistryBrowserFilters) => ({ ...prev, ...patch, cursor: undefined }),
        replace: true,
      });
    },
    [navigate],
  );

  const cursor = search.cursor;
  const hasPrevious = cursor !== undefined || cursorStack.length > 0;
  const hasNext = Boolean(meta?.hasMore && meta?.nextCursor);

  const goToCursor = useCallback(
    (nextCursor?: string) => {
      void navigate({
        search: (prev: RegistryBrowserFilters) => ({ ...prev, cursor: nextCursor }),
        replace: true,
      });
    },
    [navigate],
  );

  const goNext = () => {
    const nextCursor = meta?.nextCursor;
    if (!nextCursor) return;
    setCursorStack((stack) => (cursor ? [...stack, cursor] : stack));
    setPageIndex((index) => index + 1);
    goToCursor(nextCursor);
  };

  const goPrevious = () => {
    const previous = cursorStack[cursorStack.length - 1];
    setCursorStack((stack) => stack.slice(0, -1));
    setPageIndex((index) => Math.max(0, index - 1));
    goToCursor(previous);
  };

  const rangeStart = pageIndex * REGISTRY_PAGE_SIZE + 1;
  const rangeEnd = rangeStart - 1 + apps.length;

  const columns = useMemo(
    () => [
      columnHelper.accessor((app) => app.metadata?.title ?? app.gatewayId, {
        id: "name",
        header: "Name",
        sortFn: "text",
        cell: ({ row }) => {
          const app = row.original;
          const link = app.openUrl ?? app.hostUrl;
          const name = app.metadata?.title ?? app.gatewayId;
          return (
            <div className="flex flex-col">
              {link ? (
                <a
                  href={link}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium hover:underline"
                >
                  {name}
                </a>
              ) : (
                <span className="font-medium">{name}</span>
              )}
              <span className="font-mono text-xs text-muted-foreground">{app.accountId}</span>
            </div>
          );
        },
      }),
      columnHelper.accessor((app) => app.metadata?.claimedBy ?? "", {
        id: "owner",
        header: "Owner",
        sortFn: "alphanumeric",
        cell: ({ row }) => {
          const owner = row.original.metadata?.claimedBy;
          if (!owner) return <span className="text-muted-foreground">Unclaimed</span>;
          return (
            <div className="flex items-center gap-2">
              <Avatar>
                <AvatarFallback>{initialsOf(owner)}</AvatarFallback>
              </Avatar>
              <span className="font-mono text-xs">{owner}</span>
            </div>
          );
        },
      }),
      columnHelper.display({
        id: "type",
        header: "Type",
        cell: () => <Badge variant="secondary">App</Badge>,
      }),
      columnHelper.display({
        id: "description",
        header: "Description",
        cell: ({ row }) => {
          const description = row.original.metadata?.description;
          if (!description) return <span className="text-muted-foreground">—</span>;
          return (
            <span className="line-clamp-1 max-w-[24rem] text-muted-foreground" title={description}>
              {description}
            </span>
          );
        },
      }),
      columnHelper.display({
        id: "module",
        header: "Module URL",
        cell: ({ row }) => <ModuleUrlCell url={row.original.canonicalConfigUrl} />,
      }),
      columnHelper.accessor((app) => app.status, {
        id: "status",
        header: "Status",
        sortFn: "alphanumeric",
        cell: ({ row }) =>
          row.original.status === "ready" ? (
            <Badge variant="secondary">Ready</Badge>
          ) : (
            <Badge variant="destructive">Invalid</Badge>
          ),
      }),
      columnHelper.accessor((app) => app.depth, {
        id: "depth",
        header: "Depth",
        sortFn: "alphanumeric",
        cell: ({ row }) => <span className="tabular-nums">{row.original.depth}</span>,
      }),
      columnHelper.accessor(
        (app) => (app.metadata?.updatedAt ? Date.parse(app.metadata.updatedAt) : 0),
        {
          id: "updatedAt",
          header: "Updated",
          sortFn: "alphanumeric",
          cell: ({ row }) => <RelativeDate iso={row.original.metadata?.updatedAt ?? null} />,
        },
      ),
    ],
    [],
  );

  return (
    <section className="flex flex-col gap-4" data-testid="registry-browser">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">Registry</h1>
        <p className="text-sm text-muted-foreground">
          Apps discovered on the NEAR FastKV registry — lineage, ownership and module locations.
        </p>
      </div>
      <FilterBar search={search} onFilters={setFilters} />
      {query.isPending ? (
        <Skeleton className="h-64 w-full rounded-2xl" />
      ) : query.isError ? (
        <div
          className="rounded-2xl border border-destructive/30 p-4 text-sm"
          data-testid="registry-error"
        >
          <p className="font-medium">Couldn't load the registry.</p>
          <p className="text-muted-foreground">{query.error.message}</p>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => void query.refetch()}
            data-testid="registry-retry"
          >
            Try again
          </Button>
        </div>
      ) : (
        <>
          <div className={query.isPlaceholderData ? "opacity-60" : undefined}>
            <DataTable
              testId="registry-apps-table"
              columns={columns}
              data={apps}
              getRowId={(app) => `${app.accountId}/${app.gatewayId}`}
              empty={
                hasActiveFilters(search) ? (
                  <span>No apps match these filters.</span>
                ) : (
                  <span>Nothing is registered yet.</span>
                )
              }
            />
          </div>
          <CursorPagination
            testId="registry-pagination"
            total={meta?.total ?? 0}
            rangeStart={rangeStart}
            rangeEnd={rangeEnd}
            hasPrevious={hasPrevious}
            hasNext={hasNext}
            onPrevious={goPrevious}
            onNext={goNext}
          />
          <ListingCardGrid apps={apps.filter((app) => app.manifestDigest || app.listing)} />
        </>
      )}
    </section>
  );
}

function hasActiveFilters(search: RegistryBrowserFilters): boolean {
  return Boolean(search.q ?? search.parent ?? search.root ?? search.ancestor);
}

function FilterBar({
  search,
  onFilters,
}: {
  search: RegistryBrowserFilters;
  onFilters: (patch: Partial<RegistryBrowserFilters>) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <TextFilter
        testId="registry-search"
        placeholder="Search apps…"
        ariaLabel="Search registry"
        value={search.q}
        onCommit={(q) => onFilters({ q })}
        leading={
          <InputGroupAddon>
            <MagnifyingGlassIcon />
          </InputGroupAddon>
        }
        className="w-64"
      />
      <TextFilter
        testId="registry-filter-parent"
        placeholder="Parent account"
        ariaLabel="Filter by parent"
        value={search.parent}
        onCommit={(parent) => onFilters({ parent })}
        className="w-44"
      />
      <TextFilter
        testId="registry-filter-root"
        placeholder="Root account"
        ariaLabel="Filter by root"
        value={search.root}
        onCommit={(root) => onFilters({ root })}
        className="w-44"
      />
      <TextFilter
        testId="registry-filter-ancestor"
        placeholder="Ancestor account"
        ariaLabel="Filter by ancestor"
        value={search.ancestor}
        onCommit={(ancestor) => onFilters({ ancestor })}
        className="w-44"
      />
    </div>
  );
}

function TextFilter({
  testId,
  placeholder,
  ariaLabel,
  value,
  onCommit,
  leading,
  className,
}: {
  testId: string;
  placeholder: string;
  ariaLabel: string;
  value?: string;
  onCommit: (next: string | undefined) => void;
  leading?: ReactNode;
  className?: string;
}) {
  const [draft, setDraft] = useDebouncedCommit(value, onCommit);
  return (
    <div className={className}>
      <InputGroup>
        {leading}
        <InputGroupInput
          value={draft}
          placeholder={placeholder}
          aria-label={ariaLabel}
          onChange={(event) => setDraft(event.target.value)}
          data-testid={testId}
        />
      </InputGroup>
    </div>
  );
}

function useDebouncedCommit(
  value: string | undefined,
  onCommit: (next: string | undefined) => void,
) {
  const [draft, setDraft] = useState(value ?? "");
  useEffect(() => {
    setDraft(value ?? "");
  }, [value]);
  useEffect(() => {
    const next = draft.trim();
    if (next === (value ?? "")) return;
    const timer = window.setTimeout(() => onCommit(next || undefined), 350);
    return () => window.clearTimeout(timer);
  }, [draft, value, onCommit]);
  return [draft, setDraft] as const;
}

function ModuleUrlCell({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-1">
      <code className="max-w-[16rem] truncate text-xs text-muted-foreground" title={url}>
        {truncateMiddle(url)}
      </code>
      <Button
        variant="ghost"
        size="sm"
        aria-label="Copy module URL"
        onClick={() => {
          void navigator.clipboard?.writeText(url).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          });
        }}
        data-testid="registry-copy-url"
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </Button>
    </div>
  );
}

function RelativeDate({ iso }: { iso: string | null }) {
  const text = useClientValue(() => (iso ? formatRelative(iso) : ""), iso ?? "");
  return (
    <time dateTime={iso ?? undefined} title={iso ?? undefined}>
      {text || <span className="text-muted-foreground">—</span>}
    </time>
  );
}
