import { CheckIcon, CopyIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { Badge } from "@/ui";

export interface ListingCardApp {
  accountId: string;
  gatewayId: string;
  manifestDigest?: string | null;
  listing?: {
    readonly description: string;
    readonly iconUrl?: string;
    readonly category?: string;
    readonly tags?: readonly string[];
  } | null;
  metadata: {
    readonly title: string | null;
    readonly description: string | null;
  } | null;
}

function installCommand(app: ListingCardApp): string {
  return `bos init --source bos://${app.accountId}/${app.gatewayId}`;
}

function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="flex items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-1 font-mono text-xs text-muted-foreground transition-colors hover:bg-muted"
      aria-label="Copy install command"
      onClick={() => {
        void navigator.clipboard?.writeText(command).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
      data-testid="listing-copy-command"
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
      <span className="max-w-[18rem] truncate">{command}</span>
    </button>
  );
}

export function ListingCard({ app }: { app: ListingCardApp }) {
  const title = app.listing ? app.gatewayId : (app.metadata?.title ?? app.gatewayId);
  const description = app.listing?.description ?? app.metadata?.description;
  return (
    <div
      className="flex flex-col gap-2 rounded-2xl border border-border p-4"
      data-testid="listing-card"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">{title}</span>
        {app.listing?.category ? <Badge variant="secondary">{app.listing.category}</Badge> : null}
      </div>
      <p className="line-clamp-2 text-sm text-muted-foreground" title={description ?? undefined}>
        {description ?? "No listing description."}
      </p>
      {app.listing?.tags && app.listing.tags.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {app.listing.tags.map((tag) => (
            <Badge key={tag} variant="outline">
              {tag}
            </Badge>
          ))}
        </div>
      ) : null}
      {app.manifestDigest ? (
        <code className="font-mono text-xs text-muted-foreground" title={app.manifestDigest}>
          digest {app.manifestDigest.slice(0, 16)}…
        </code>
      ) : null}
      <CopyCommand command={installCommand(app)} />
    </div>
  );
}

export function ListingCardGrid({ apps }: { apps: ListingCardApp[] }) {
  if (apps.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" data-testid="listing-cards">
      <h2 className="text-sm font-medium text-muted-foreground">Listings</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {apps.map((app) => (
          <ListingCard key={`${app.accountId}/${app.gatewayId}`} app={app} />
        ))}
      </div>
    </section>
  );
}
