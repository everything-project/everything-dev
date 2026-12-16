/**
 * The spike runner. Boots the supervisor per the descriptor, runs the demo
 * scenario (required sibling, typed errors across carriers, streaming, crash
 * recovery), prints the measurement transcript, then leaves the dashboard up.
 *
 *   pnpm start                — mixed carriers: vault as a program, orchestrator in-process
 *   pnpm start:in-process     — everything in-process (the one-descriptor-flip demo)
 */
import { Effect } from "effect";
import { buildUnitRuntime, inProcessCarrier, type CarrierClient } from "./bridge";
import { buildDescriptor } from "./descriptor";
import { Supervisor } from "./supervisor";

const mode = process.argv.includes("--in-process") ? "in-process" : "mixed";
const supervisor = new Supervisor(buildDescriptor(mode));

const measure = async (label: string, calls: Array<Promise<unknown>>) => {
  const started = Date.now();
  await Promise.all(calls);
  const total = Date.now() - started;
  console.log(`  ${label.padEnd(46)} ${total}ms total, ${(total / calls.length).toFixed(2)}ms/call (parallel)`);
  return total / calls.length;
};

const sequence = async (calls: Array<Promise<unknown>>) => {
  const started = Date.now();
  for (const call of calls) await call;
  return Date.now() - started;
};

const demo = async () => {
  console.log(`\n== effect-native units spike — mode: ${mode} ==\n`);
  const bootStarted = Date.now();
  await supervisor.start();
  const bootMs = Date.now() - bootStarted;
  console.log(`supervisor: units booted in ${bootMs}ms — dashboard http://127.0.0.1:4610\n`);

  // ── latency: the vault unit through its descriptor carrier ──
  const vault = supervisor.clientFor("vault");
  await measure("vault ping ×30 (descriptor carrier)", Array.from({ length: 30 }, () =>
    (vault({ feature: "measure" }) as { ping: () => Promise<unknown> }).ping(),
  ));

  // ── latency: the same unit in-process, for contrast ──
  if (mode === "mixed") {
    const [{ router: vaultRouter }, { Live: vaultLive }] = await Promise.all([
      import("./units/vault/handlers"),
      import("./units/vault/service"),
    ]);
    const shadow = await Effect.runPromise(buildUnitRuntime(vaultLive));
    const shadowFactory: CarrierClient<never> = inProcessCarrier(vaultRouter, shadow, {});
    await measure("vault ping ×30 (same unit, in-process)", Array.from({ length: 30 }, () =>
      (shadowFactory({ feature: "measure" }) as { ping: () => Promise<unknown> }).ping(),
    ));
    await shadow.close();
  }

  // ── the required sibling, happy path ──
  const vaultApi = vault({ feature: "demo" }) as {
    putSecret: (input: { key: string; value: string }) => Promise<unknown>;
  };
  await vaultApi.putSecret({ key: "deploy-token", value: "tok-secret-value" });
  console.log('  put vault secret "deploy-token" (feature: demo)');

  const deployStarted = Date.now();
  const deployResult = await supervisor.call<{ viaCarrier: string; deploymentId: string }>(
    "orchestrator",
    "demo",
    (client) =>
      (client as { deploy: (input: { stage: string }) => Promise<{ viaCarrier: string; deploymentId: string }> })
        .deploy({ stage: "stage-1" }),
  );
  console.log(
    `  orchestrator.deploy → ${deployResult.deploymentId} (vault carrier: ${supervisor.carrierLabel("vault")}) (${Date.now() - deployStarted}ms)`,
  );
  console.log("  ^ the sibling call carried feature \"demo\" across the carrier — check the usage table");

  // ── typed errors across the carrier ──
  const vaultTyped = vault({ feature: "demo" }) as {
    deleteSecret: (input: { key: string }) => Promise<unknown>;
  };
  await vaultTyped.deleteSecret({ key: "deploy-token" });
  try {
    await supervisor.call("orchestrator", "demo", (client) =>
      (client as { deploy: (input: { stage: string }) => Promise<unknown> }).deploy({ stage: "stage-2" }),
    );
    console.log("  ERROR: expected DEPLOY_BLOCKED");
  } catch (error) {
    const code = (error as { code?: string }).code;
    console.log(
      `  deploy with missing token → typed failure: ${code === "DEPLOY_BLOCKED" ? "DEPLOY_BLOCKED" : String(error).slice(0, 80)} ✓`,
    );
  }

  // ── streaming across the carrier ──
  await vaultApi.putSecret({ key: "deploy-token", value: "tok-restored-value" });
  const streamStarted = Date.now();
  const watched = await supervisor.call<Array<{ key: string; seq: number }>>(
    "vault",
    "demo",
    async (client) => {
      const iterable = await (
        client as unknown as {
          watchChanges: (input: { max: number }) => Promise<AsyncIterable<{ key: string; seq: number }>>;
        }
      ).watchChanges({ max: 3 });
      const events: Array<{ key: string; seq: number }> = [];
      for await (const event of iterable) events.push(event);
      return events;
    },
  );
  console.log(
    `  watchChanges ×${watched.length} streamed (${Date.now() - streamStarted}ms): ${watched.map((e) => `${e.key}#${e.seq}`).join(", ")}`,
  );

  // ── the managed surface: crash + supervisor recovery ──
  const recoveryStarted = Date.now();
  const crashMessage = await supervisor.crashUnit("vault");
  console.log(`  ${crashMessage}`);
  // during the outage window the sibling call degrades — this is the
  // boot-time/bootling dependency story: the orchestrator stays up, the
  // failure is typed, the composition continues
  try {
    await supervisor.call("orchestrator", "demo", (client) =>
      (client as { deploy: (input: { stage: string }) => Promise<unknown> }).deploy({ stage: "during-outage" }),
    );
    console.log("  deploy during outage → unexpected success");
  } catch (error) {
    const message = (error as { message?: string }).message ?? String(error);
    console.log(`  deploy during outage → typed degradation: ${message.slice(0, 72)}`);
  }
  // wait for the supervisor's restart to land
  let recovered = false;
  const recoveryDeadline = Date.now() + 15_000;
  while (Date.now() < recoveryDeadline) {
    try {
      const vaultAgain = supervisor.clientFor("vault");
      await (vaultAgain({ feature: "supervisor" }) as { ping: () => Promise<unknown> }).ping();
      recovered = true;
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  console.log(
    recovered
      ? `  vault recovered by supervisor in ${Date.now() - recoveryStarted}ms ✓`
      : "  vault did NOT recover in 15s ✗",
  );

  console.log("\nmeasurements are transcript-level; full numbers live in the dashboard usage table");
  console.log("supervisor stays up — open http://127.0.0.1:4610 (Ctrl-C to stop)\n");
};

demo().catch(async (error) => {
  console.error(`spike failed: ${error instanceof Error ? error.stack : String(error)}`);
  await supervisor.stop();
  process.exit(1);
});

process.on("SIGINT", () => {
  void supervisor.stop().then(() => process.exit(0));
});
