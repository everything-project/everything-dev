import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { useApiClient } from "@/app";
import { ConfirmDialog, EmptyState, Skeleton } from "@/components";
import { SectionHeader } from "@/components/app-components";
import {} from "@/components/deploys/custody";
import {} from "@/components/deploys/fleet";
import {} from "@/components/deploys/your-domains";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {} from "@/components/ui/viewport-aside";
import { secretQueryKeys, secretsListQueryOptions } from "@/lib/deploys-queries";
import {} from "@/lib/use-near-account";

export function SecretsSection({
  account,
  gateway,
  canManage,
  nearAccountId,
}: {
  account: string;
  gateway: string;
  canManage: boolean;
  nearAccountId: string | null;
}) {
  const apiClient = useApiClient();
  const queryClient = useQueryClient();
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const [namespace, setNamespace] = useState<"runtime" | "mine">("runtime");

  const target =
    namespace === "mine" && nearAccountId
      ? { account: nearAccountId, gateway }
      : { account, gateway };

  const secrets = useQuery(
    secretsListQueryOptions(apiClient, target.account, target.gateway, ownDeclaredSecrets()),
  );

  const setSecret = useMutation({
    mutationFn: (input: { name: string; value: string }) =>
      apiClient.secrets.set({ ...target, name: input.name, value: input.value }),
    onSuccess: (result) => {
      toast.success(`Secret ${result.name} stored; never echoed back`);
      void queryClient.invalidateQueries({
        queryKey: secretQueryKeys.byNamespace(account, gateway),
      });
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "Storing the secret failed");
    },
  });

  const removeSecret = useMutation({
    mutationFn: (name: string) => apiClient.secrets.remove({ ...target, name }),
    onSuccess: (result) => {
      setRemoveTarget(null);
      if (result.removed) {
        toast.success("Secret removed");
      } else {
        toast.error("No secret found");
      }
      void queryClient.invalidateQueries({
        queryKey: secretQueryKeys.byNamespace(account, gateway),
      });
    },
    onError: (error) => {
      setRemoveTarget(null);
      toast.error(error instanceof Error ? error.message : "Removing the secret failed");
    },
  });

  const rows = secrets.data?.secrets ?? [];

  return (
    <section className="flex flex-col gap-6">
      <SectionHeader title="Secrets" sectionTestId="deploys.section.secrets" />
      <form
        className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
        data-testid="deploys-secrets-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canManage) {
            toast.error("Manage your own runtime's secrets; switch the namespace above");
            return;
          }
          const data = new FormData(event.currentTarget);
          const name = data.get("name");
          const value = data.get("value");
          if (typeof name === "string" && name.trim() && typeof value === "string" && value) {
            setSecret.mutate({ name: name.trim(), value });
            event.currentTarget.reset();
          }
        }}
      >
        <div className="flex w-full flex-col gap-2 sm:w-auto">
          <Label htmlFor="deploys-secret-name">Name</Label>
          <Input
            id="deploys-secret-name"
            name="name"
            required
            placeholder="AI_API_KEY"
            className="w-full font-mono sm:w-56"
            data-testid="deploys-secret-name-input"
          />
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto">
          <Label htmlFor="deploys-secret-value">Value</Label>
          <Input
            id="deploys-secret-value"
            name="value"
            type="password"
            required
            placeholder="sealed on set, never echoed"
            className="w-full font-mono sm:w-72"
            data-testid="deploys-secret-value-input"
          />
        </div>
        <Button
          type="submit"
          className="w-full sm:w-auto"
          disabled={setSecret.isPending}
          data-testid="deploys-secret-set"
        >
          {setSecret.isPending ? "Storing…" : "Store secret"}
        </Button>
        {nearAccountId && (
          <div className="flex w-full flex-col gap-2 sm:w-auto">
            <Label htmlFor="deploys-secret-namespace">Namespace</Label>
            <select
              id="deploys-secret-namespace"
              value={namespace}
              onChange={(event) => setNamespace(event.target.value === "mine" ? "mine" : "runtime")}
              className="h-9 rounded-md border border-border bg-background px-3 text-sm"
              data-testid="deploys-secret-namespace-select"
            >
              <option value="runtime">this runtime ({account})</option>
              <option value="mine">my NEAR account ({nearAccountId})</option>
            </select>
          </div>
        )}
      </form>

      {secrets.isPending ? (
        <Skeleton className="h-16 w-full rounded-2xl" />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No secrets stored"
          description={`Vault rows for ${target.account}/${target.gateway}, delivered to every deployed stage via the identity env.`}
        />
      ) : (
        <div className="flex flex-col gap-3">
          {rows.map((entry) => (
            <div
              key={entry.name}
              className="flex flex-wrap items-center gap-3 rounded-2xl border border-border p-4"
              data-testid={`deploys-secret-${entry.name}`}
            >
              <span className="font-mono text-foreground">{entry.name}</span>
              <Badge variant={entry.state === "set" ? "default" : "outline"}>{entry.state}</Badge>
              {canManage && entry.state === "set" && (
                <div className="ml-auto">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={removeSecret.isPending}
                    data-testid={`deploys-secret-remove-${entry.name}`}
                    onClick={() => setRemoveTarget(entry.name)}
                  >
                    Remove
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={removeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
        title={`Remove secret ${removeTarget ?? ""}?`}
        description="Redeployed stages stop receiving it; a stage re-converge composes the identity env from the vault's remaining rows."
        confirmLabel="Remove"
        variant="destructive"
        isPending={removeSecret.isPending}
        onConfirm={() => {
          if (removeTarget !== null) removeSecret.mutate(removeTarget);
        }}
      />
    </section>
  );
}

function ownDeclaredSecrets(): string[] | undefined {
  const config = (globalThis as { __RUNTIME_CONFIG__?: { secrets?: string[] } }).__RUNTIME_CONFIG__;
  return config?.secrets;
}
