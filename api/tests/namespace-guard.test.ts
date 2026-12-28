import { Context } from "effect";
import { describe, expect, it, vi } from "vitest";
import { DatabaseTag } from "@/db/layer";
import { stageDeployments } from "@/db/schema";
import { authedContext, getPluginClient, getTestEffectContext } from "./setup";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const OWN = { account: "vault-test.near", gateway: "vault-test.dev" };
const FOREIGN = { account: "someone-else.near", gateway: "someone-else.dev" };

const dbFromContext = () => Context.get(getTestEffectContext() as never, DatabaseTag);

const seedStage = async (
  stage: string,
  namespace: { account: string; gateway: string },
  lastStatus = "deployed",
) => {
  const db = dbFromContext();
  await db
    .insert(stageDeployments)
    .values({
      stage,
      account: namespace.account,
      gateway: namespace.gateway,
      lastStatus,
      lastDeployedAt: new Date(),
    })
    .onConflictDoNothing();
};

const scopedKeyContext = (
  namespace: { account: string; gateway: string },
  permissions?: Record<string, string[]>,
) => ({
  userId: "key-caller",
  user: { id: "key-caller", email: "key@example.com", name: "Key Caller" },
  apiKey: {
    id: "key-1",
    name: "test key",
    permissions: permissions ?? {},
    metadata: JSON.stringify(namespace),
  },
});

describe("secrets namespace ownership (#1120)", () => {
  it("a second user's session cannot set, list, or remove another namespace's secrets", async () => {
    const client = await getPluginClient({
      userId: "intruder-1",
      user: { id: "intruder-1", email: "intruder@example.com", name: "Intruder" },
    });
    await expect(
      client.secrets.set({ ...FOREIGN, name: "AI_API_KEY", value: "v" }),
    ).rejects.toThrow(/own namespace/i);
    await expect(client.secrets.list({ ...FOREIGN })).rejects.toThrow(/own namespace/i);
    await expect(client.secrets.remove({ ...FOREIGN, name: "AI_API_KEY" })).rejects.toThrow(
      /own namespace/i,
    );
  });

  it("a deny-all API key cannot touch a namespace it is not scoped to", async () => {
    const client = await getPluginClient(scopedKeyContext(OWN));
    await expect(
      client.secrets.set({ ...FOREIGN, name: "AI_API_KEY", value: "v" }),
    ).rejects.toThrow(/not scoped to this namespace/i);
    await expect(client.secrets.list({ ...FOREIGN })).rejects.toThrow(/not scoped/);
    await expect(client.secrets.remove({ ...FOREIGN, name: "AI_API_KEY" })).rejects.toThrow(
      /not scoped/,
    );
  });

  it("an API key without scope metadata is refused everywhere", async () => {
    const client = await getPluginClient({
      userId: "scopeless-key",
      user: null,
      apiKey: { id: "k", name: "k", permissions: {}, metadata: null },
    });
    await expect(client.secrets.set({ ...OWN, name: "AI_API_KEY", value: "v" })).rejects.toThrow(
      /missing namespace scope metadata/i,
    );
  });

  it("an API key scoped to the namespace manages it", async () => {
    const client = await getPluginClient(scopedKeyContext(OWN));
    const stored = await client.secrets.set({ ...OWN, name: "KEYED_SECRET", value: "v" });
    expect(stored.name).toBe("KEYED_SECRET");
    const list = await client.secrets.list({ ...OWN });
    expect(list.secrets?.find((entry) => entry.name === "KEYED_SECRET")).toEqual({
      name: "KEYED_SECRET",
      state: "set",
    });
  });
});

describe("linked-account self-service (ADR 0062)", () => {
  const linkedSession = {
    userId: "efiz-user",
    user: { id: "efiz-user", email: "efiz@example.com", name: "Efiz" },
    near: {
      primaryAccountId: "efiz.near",
      linkedAccounts: [
        { accountId: "efiz.near", network: "mainnet", publicKey: "k", isPrimary: true },
      ],
    },
  };

  it("a session may manage the namespace of a linked NEAR account", async () => {
    const client = await getPluginClient(linkedSession);
    const stored = await client.secrets.set({
      account: "efiz.near",
      gateway: "efiz.everything.dev",
      name: "AI_API_KEY",
      value: "tenant-secret",
    });
    expect(stored.name).toBe("AI_API_KEY");

    const created = await client.nodes.create({
      zone: "vault-test.dev",
      gateway: "efiz.vault-test.dev",
      tenantAccountId: "efiz.near",
      tenancy: "dedicated",
    });
    expect(created.hostname).toBe("efiz.vault-test.dev");
    expect(created.status).toBe("active");
  });

  it("a linked session still cannot manage someone else's namespace", async () => {
    const client = await getPluginClient(linkedSession);
    await expect(
      client.secrets.set({
        account: "someone-else.near",
        gateway: "someone-else.dev",
        name: "AI_API_KEY",
        value: "v",
      }),
    ).rejects.toThrow(/not yours/i);
  });
});

describe("stages namespace ownership (#1120)", () => {
  const FOREIGN_STAGE = `guard-foreign-${process.pid}`;
  const OWN_STAGE = `guard-own-${process.pid}`;

  it("a second user's session cannot deploy or destroy another namespace's stages", async () => {
    const client = await getPluginClient({
      userId: "intruder-1",
      user: { id: "intruder-1", email: "intruder@example.com", name: "Intruder" },
    });
    await expect(client.hosting.stages.deploy({ stage: "hijack", ...FOREIGN })).rejects.toThrow(
      /own namespace/i,
    );
    await expect(client.hosting.rollback({ ...FOREIGN, blockHeight: 1 })).rejects.toThrow(
      /own namespace/i,
    );
  });

  it("a foreign-scoped API key cannot deploy another namespace's stages", async () => {
    const client = await getPluginClient(scopedKeyContext(OWN));
    await expect(client.hosting.stages.deploy({ stage: "hijack", ...FOREIGN })).rejects.toThrow(
      /not scoped to this namespace/i,
    );
  });

  it("a second user's session cannot destroy another namespace's recorded stage", async () => {
    await seedStage(FOREIGN_STAGE, FOREIGN);
    const client = await getPluginClient({
      userId: "intruder-3",
      user: { id: "intruder-3", email: "intruder@example.com", name: "Intruder" },
    });
    await expect(client.hosting.stages.destroy({ stage: FOREIGN_STAGE })).rejects.toThrow(
      /not yours/i,
    );
    await expect(client.hosting.stages.status({ stage: FOREIGN_STAGE })).rejects.toThrow(
      /not yours/i,
    );
  });

  it("an API key not scoped to the namespace cannot destroy its recorded stage", async () => {
    await seedStage(FOREIGN_STAGE, FOREIGN);
    const client = await getPluginClient(scopedKeyContext(OWN));
    await expect(client.hosting.stages.destroy({ stage: FOREIGN_STAGE })).rejects.toThrow(
      /not scoped to this namespace/i,
    );
  });

  it("a recorded stage in the runtime's own namespace is observable by any signed-in session", async () => {
    await seedStage(OWN_STAGE, OWN);
    const session = await getPluginClient(authedContext("operator-1"));
    await expect(session.hosting.stages.status({ stage: OWN_STAGE })).resolves.toMatchObject({
      stage: OWN_STAGE,
    });
    await expect(session.hosting.stages.destroy({ stage: OWN_STAGE })).resolves.toMatchObject({
      stage: OWN_STAGE,
    });
  });

  it("a stage with no owner record reports not-found without touching the substrate", async () => {
    const client = await getPluginClient(authedContext("operator-1"));
    const unrecorded = `guard-unrecorded-${process.pid}`;
    await expect(client.hosting.stages.destroy({ stage: unrecorded })).resolves.toMatchObject({
      status: "not-found",
    });
    await expect(client.hosting.stages.status({ stage: unrecorded })).resolves.toMatchObject({
      status: "not-found",
    });
  });

  it("the stages list is scoped to the caller's namespaces", async () => {
    await seedStage(FOREIGN_STAGE, FOREIGN);
    await seedStage(OWN_STAGE, OWN, "destroyed");
    const intruder = await getPluginClient({
      userId: "intruder-5",
      user: { id: "intruder-5", email: "intruder@example.com", name: "Intruder" },
    });
    const listed = await intruder.hosting.stages.list();
    const names = listed.stages.map((row) => row.stage);
    expect(names).toContain(OWN_STAGE);
    expect(names).not.toContain(FOREIGN_STAGE);
  });

  it("an API key without scope metadata cannot list stages", async () => {
    const client = await getPluginClient({
      userId: "scopeless-2",
      user: null,
      apiKey: { id: "k", name: "k", permissions: {}, metadata: null },
    });
    await expect(client.hosting.stages.list()).rejects.toThrow(/missing namespace scope metadata/i);
  });
});

describe("custody-account self-service (#1251)", () => {
  const CUSTODY = { account: "custody-wallet.testnet", gateway: "custody-wallet.dev" };
  const custodySession = {
    userId: "custody-user",
    user: { id: "custody-user", email: "custody@example.com", name: "Custody" },
    near: {
      primaryAccountId: null,
      linkedAccounts: [],
      custodyAccounts: [CUSTODY.account],
    },
  };

  it("a session passes the namespace guard for its custody wallet's namespace", async () => {
    const client = await getPluginClient(custodySession);
    await expect(
      client.hosting.stages.deploy({
        stage: `custody-guard-${process.pid}`,
        ...CUSTODY,
      }),
    ).rejects.toThrow(/No image pin/i);
  });

  it("a custody session still cannot deploy someone else's namespace", async () => {
    const client = await getPluginClient(custodySession);
    await expect(client.hosting.stages.deploy({ stage: "hijack", ...FOREIGN })).rejects.toThrow(
      /own namespace/i,
    );
    await expect(
      client.secrets.set({ ...FOREIGN, name: "AI_API_KEY", value: "v" }),
    ).rejects.toThrow(/own namespace/i);
  });

  it("a custody session maps a domain under the custody identity and removes it", async () => {
    const client = await getPluginClient(custodySession);
    const created = await client.nodes.create({
      zone: OWN.gateway,
      gateway: OWN.gateway,
      tenantAccountId: CUSTODY.account,
      tenancy: "dedicated",
    });
    expect(created.hostname).toBe("custody-wallet.vault-test.dev");
    expect(created.status).toBe("active");

    const removed = await client.nodes.remove({ hostname: created.hostname });
    expect(removed.removed).toBe(true);
  });

  it("a custody session cannot map a domain for a foreign account", async () => {
    const client = await getPluginClient(custodySession);
    await expect(
      client.nodes.create({
        zone: "someone-else.dev",
        gateway: "someone-else.dev",
        tenantAccountId: "someone-else.near",
        tenancy: "dedicated",
      }),
    ).rejects.toThrow(/requires it to be this runtime's own zone/i);
  });
});
