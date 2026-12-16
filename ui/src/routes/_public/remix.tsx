import { CheckIcon, CopyIcon, PuzzlePieceIcon } from "@phosphor-icons/react";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { useApiClient } from "@/app";
import { Button } from "@/components";
import { PageContainer, PageHeader } from "@/components/app-components";
import { Input } from "@/components/ui/input";
import { pageTitle } from "@/lib/page-title";
import {
  buildRemixAppDescriptor,
  buildRemixImportCommand,
  buildRemixInitCommand,
} from "@/lib/remix";
import { shareOrCopy } from "@/lib/share";

interface RemixSearch {
  app?: string;
}

export const Route = createFileRoute("/_public/remix")({
  validateSearch: (search: Record<string, unknown>): RemixSearch => ({
    app: typeof search.app === "string" ? search.app : undefined,
  }),
  loader: async ({ context }) => {
    return { runtimeConfig: context.runtimeConfig };
  },
  head: ({ match }) => ({
    meta: [
      { title: pageTitle("Remix an app", match.context.runtimeConfig) },
      {
        name: "description",
        content:
          "Pick a published runtime and generate the exact bos init / bos import commands plus an authored bos.app.ts — previewed with --dry-run, parsed by the real CLI.",
      },
    ],
  }),
  component: RemixPage,
});

const DEFAULT_SOURCE = "dev.everything.near/everything.dev";

function RemixPage() {
  const { app } = Route.useSearch();
  const apiClient = useApiClient();

  const [source, setSource] = useState(app ?? DEFAULT_SOURCE);
  const [account, setAccount] = useState("");
  const [domain, setDomain] = useState("");
  const [copied, setCopied] = useState<string | null>(null);

  const [inspectState, setInspectState] = useState<"idle" | "loading" | "error" | "done">("idle");
  const [repoUrl, setRepoUrl] = useState<string | null>(null);
  const [plugins, setPlugins] = useState<Array<{ key: string; sourceRef: string }>>([]);

  const extendsRef = source.trim();
  const useCommand = extendsRef ? buildRemixInitCommand({ extendsRef }) : "";
  const extendCommand =
    extendsRef && domain.trim()
      ? buildRemixInitCommand({
          extendsRef,
          domain: domain.trim(),
          ...(account.trim() ? { account: account.trim() } : {}),
          level: "advanced",
        })
      : "";
  const descriptor =
    extendsRef && account.trim() && domain.trim()
      ? buildRemixAppDescriptor({
          extendsRef,
          account: account.trim(),
          domain: domain.trim(),
          ...(domain.trim() ? { title: domain.trim().split(".")[0] } : {}),
          level: "advanced",
          ...(plugins.length > 0 ? { plugins } : {}),
        })
      : "";

  const copy = async (testId: string, text: string) => {
    try {
      const result = await shareOrCopy(text);
      if (result === "cancelled") return;
      setCopied(testId);
      if (result === "copied") toast.success("Copied — paste it into your agent or terminal");
      setTimeout(() => setCopied(null), 2000);
    } catch {
      toast.error("Couldn't copy. Select the text and copy it instead.");
    }
  };

  const inspect = async () => {
    const [accountId, gatewayId] = extendsRef.replace(/^bos:\/\//, "").split("/");
    if (!accountId || !gatewayId) {
      toast.error("Enter the source as account/gateway");
      return;
    }
    setInspectState("loading");
    try {
      const response = await apiClient.registry.getRegistryApp({ accountId, gatewayId });
      const detail = (response as { data?: { metadata?: { repoUrl?: string | null } } }).data;
      setRepoUrl(detail?.metadata?.repoUrl ?? null);
      const resolvedPlugins = ((
        detail as { resolvedConfig?: { plugins?: Record<string, unknown> } }
      )?.resolvedConfig?.plugins ?? {}) as Record<string, unknown>;
      const entries: Array<{ key: string; sourceRef: string }> = [];
      for (const [key, entry] of Object.entries(resolvedPlugins)) {
        if (!entry || typeof entry !== "object") continue;
        const extendsRef_ = (entry as { extends?: unknown }).extends;
        if (typeof extendsRef_ === "string") entries.push({ key, sourceRef: extendsRef_ });
      }
      setPlugins(entries);
      setInspectState("done");
    } catch {
      setInspectState("error");
    }
  };

  const dryRunCommand = repoUrl
    ? buildRemixImportCommand({ workspace: "ui", from: repoUrl, dryRun: true })
    : "";
  const importCommand = repoUrl
    ? buildRemixImportCommand({ workspace: "ui", from: repoUrl, yes: true })
    : "";

  return (
    <PageContainer variant="default">
      <PageHeader
        headerTestId="remix.heading"
        icon={PuzzlePieceIcon}
        title="Remix an app"
        description="Use it, extend it, or customize it — the commands are generated against the real CLI parsers, and the import always previews with --dry-run first."
      />

      <section className="flex max-w-2xl flex-col gap-4" data-testid="remix.source">
        <div className="flex flex-col gap-1 text-sm text-muted-foreground">
          <label htmlFor="remix-source">Source runtime (account/gateway)</label>
          <Input
            id="remix-source"
            value={source}
            onChange={(event) => setSource(event.target.value)}
            placeholder="dev.everything.near/everything.dev"
            data-testid="remix.source-input"
          />
        </div>
        <div className="flex flex-wrap gap-4">
          <div className="flex flex-col gap-1 text-sm text-muted-foreground">
            <label htmlFor="remix-account">Your NEAR account</label>
            <Input
              id="remix-account"
              value={account}
              onChange={(event) => setAccount(event.target.value)}
              placeholder="myapp.near"
              data-testid="remix.account-input"
              className="w-56"
            />
          </div>
          <div className="flex flex-col gap-1 text-sm text-muted-foreground">
            <label htmlFor="remix-domain">Your domain</label>
            <Input
              id="remix-domain"
              value={domain}
              onChange={(event) => setDomain(event.target.value)}
              placeholder="myapp.everything.dev"
              data-testid="remix.domain-input"
              className="w-64"
            />
          </div>
        </div>
      </section>

      <section className="flex max-w-2xl flex-col gap-3" data-testid="remix.use">
        <h2 className="text-lg font-semibold text-foreground">Use</h2>
        <p className="text-sm text-muted-foreground">
          Compose it remotely — no source copy, your config overrides only what changes.
        </p>
        <CommandRow
          testId="remix.use"
          command={useCommand}
          copied={copied === "remix.use"}
          onCopy={() => void copy("remix.use", useCommand)}
        />
      </section>

      <section className="flex max-w-2xl flex-col gap-3" data-testid="remix.extend">
        <h2 className="text-lg font-semibold text-foreground">Extend</h2>
        <p className="text-sm text-muted-foreground">
          A child of your own: local overrides on top of the inherited base. Fill in your account
          and domain above.
        </p>
        {extendCommand ? (
          <CommandRow
            testId="remix.extend"
            command={extendCommand}
            copied={copied === "remix.extend"}
            onCopy={() => void copy("remix.extend", extendCommand)}
          />
        ) : (
          <p className="text-sm text-muted-foreground" data-testid="remix.extend.pending">
            Waiting for your domain…
          </p>
        )}
        {descriptor && (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">
              The authored config it scaffolds (you own this file — edit freely):
            </p>
            <pre
              className="max-h-80 overflow-auto rounded-lg border border-border bg-card p-4 font-mono text-xs whitespace-pre text-foreground"
              data-testid="remix.extend.config"
            >
              {descriptor}
            </pre>
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              data-testid="remix.extend.config-copy"
              onClick={() => void copy("remix.extend.config", descriptor)}
            >
              {copied === "remix.extend.config" ? <CheckIcon /> : <CopyIcon />}
              {copied === "remix.extend.config" ? "Copied" : "Copy bos.app.ts"}
            </Button>
          </div>
        )}
      </section>

      <section className="flex max-w-2xl flex-col gap-3" data-testid="remix.customize">
        <h2 className="text-lg font-semibold text-foreground">Customize</h2>
        <p className="text-sm text-muted-foreground">
          Pin the source, then edit it locally — <code className="font-mono">bos import</code>{" "}
          copies the subtree and declares it in your config.
        </p>
        {inspectState === "idle" && (
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            data-testid="remix.inspect"
            onClick={() => void inspect()}
          >
            Look up the source repository
          </Button>
        )}
        {inspectState === "loading" && (
          <p className="text-sm text-muted-foreground" data-testid="remix.inspect-loading">
            Reading the registry…
          </p>
        )}
        {inspectState === "error" && (
          <p className="text-sm text-muted-foreground" data-testid="remix.customize.unavailable">
            The registry has no record for this runtime — Customize needs a published source. Use or
            Extend still work: they compose remotely and need no source at all.
          </p>
        )}
        {inspectState === "done" && !repoUrl && (
          <p className="text-sm text-muted-foreground" data-testid="remix.customize.unavailable">
            No source repository is published for this runtime — Customize is unavailable. Use or
            Extend still work: they compose remotely and need no source at all.
          </p>
        )}
        {inspectState === "done" && repoUrl && dryRunCommand && (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">Preview first — this writes nothing:</p>
            <CommandRow
              testId="remix.customize.dry-run"
              command={dryRunCommand}
              copied={copied === "remix.customize.dry-run"}
              onCopy={() => void copy("remix.customize.dry-run", dryRunCommand)}
            />
            <p className="text-sm text-muted-foreground">Then run it for real:</p>
            <CommandRow
              testId="remix.customize"
              command={importCommand}
              copied={copied === "remix.customize"}
              onCopy={() => void copy("remix.customize", importCommand)}
            />
          </div>
        )}
      </section>
    </PageContainer>
  );
}

function CommandRow({
  testId,
  command,
  copied,
  onCopy,
}: {
  testId: string;
  command: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <pre
        className="overflow-x-auto rounded-lg border border-border bg-card p-4 font-mono text-sm whitespace-pre-wrap text-foreground"
        data-testid={`${testId}.command`}
      >
        {command}
      </pre>
      <Button
        variant="outline"
        size="sm"
        className="self-start"
        data-testid={`${testId}.copy`}
        onClick={onCopy}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
