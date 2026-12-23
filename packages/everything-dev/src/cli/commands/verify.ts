import process from "node:process";
import { colors, icons } from "../../utils/theme";
import type { ResultRenderer } from "./context";

export const verifyRenderers: Record<string, ResultRenderer> = {
  mfCheck: async (result, _ctx) => {
    console.log();
    console.log(
      `  ${colors.dim("Host")}   ${result.hostReachable ? colors.green("OK  ") : colors.error("FAIL")}  ${
        result.hostVersion ?? "unreachable"
      }${result.hostReason ? `  (${result.hostReason})` : ""}`,
    );
    for (const r of result.remotes) {
      const tag = r.ok ? colors.green("OK  ") : colors.error("FAIL");
      console.log(
        `  ${colors.dim(r.role.padEnd(10))} ${tag} ${r.url}  pluginVersion=${r.pluginVersion ?? "?"}${
          r.reason ? `  ↳ ${r.reason}` : ""
        }`,
      );
    }
    if (result.ui) {
      for (const remote of result.ui.remotes) {
        const tag = remote.ok ? colors.green("OK  ") : colors.error("FAIL");
        console.log(
          `  ${colors.dim(`ui:${remote.remote}`.padEnd(10))} ${tag} ${remote.url}${
            remote.reason ? `  ↳ ${remote.reason}` : ""
          }`,
        );
      }
    }
    if (result.consumerCapabilities) {
      const { consumers } = result.consumerCapabilities;
      for (const entry of consumers) {
        const tag =
          entry.missing.length === 0 && !entry.reason ? colors.green("OK  ") : colors.error("FAIL");
        console.log(
          `  ${colors.dim("facade".padEnd(10))} ${tag} ${entry.consumer} → ${entry.source}${entry.expose}${
            entry.missing.length > 0 ? `  ↳ missing: ${entry.missing.join(", ")}` : ""
          }${entry.reason ? `  ↳ ${entry.reason}` : ""}`,
        );
      }
    }
    if (result.capabilities) {
      const { ok, reachable, web, node, reason } = result.capabilities;
      const rows: Array<{ env: string; name: string; present: boolean }> = [
        ...web.map((expose: { name: string; present: boolean }) => ({
          env: "web",
          ...expose,
        })),
        ...node.map((expose: { name: string; present: boolean }) => ({
          env: "node",
          ...expose,
        })),
      ];
      for (const row of rows) {
        const tag = row.present ? colors.green("OK  ") : colors.error("MISS");
        console.log(`  ${colors.dim(`cap:${row.env}`.padEnd(10))} ${tag} ${row.name}`);
      }
      if (!ok) {
        console.log(
          `  ${colors.dim("capabilities")} ${colors.error("FAIL")}  ${
            reachable ? "missing exposes" : "provider manifests unreachable"
          }${reason ? `  ↳ ${reason}` : ""}`,
        );
      }
    }
    if (result.manifest) {
      for (const v of result.manifest.violations) {
        console.log(`  ${colors.dim("manifest".padEnd(10))} ${colors.error("FAIL")} ${v.message}`);
      }
      if (result.manifest.ok) {
        console.log(
          `  ${colors.dim("manifest".padEnd(10))} ${colors.green("OK  ")} release contract satisfied`,
        );
      }
    }
    console.log();
    if (result.status !== "ok") {
      console.log(
        colors.error(
          "  mf-compat: ✗ federation manifests NOT compatible — redeploy affected plugin(s) so pluginVersion and shared versions match host",
        ),
      );
      console.log();
      process.exit(1);
    }
    console.log(colors.green("  mf-compat: ✓ all federation manifests compatible"));
    console.log();
    return;
  },

  verify: async (result, ctx) => {
    if ((ctx.input as { json?: boolean }).json === true) {
      console.log(JSON.stringify(result, null, 2));
      if (result.status === "fail") process.exit(1);
      return;
    }
    console.log();
    if (result.error) {
      console.error(`[CLI] ${result.error}`);
      console.log();
      process.exit(1);
    }
    if (result.freshness) {
      const tag = result.freshness.behind ? colors.yellow("DRIFT") : colors.green("OK  ");
      console.log(`  ${colors.dim("release".padEnd(10))} ${tag}  ${result.freshness.message}`);
    }
    for (const remote of result.remotes) {
      const tag =
        remote.manifestOk && remote.mismatches.length === 0 && remote.signature?.ok !== false
          ? colors.green("OK  ")
          : colors.error("FAIL");
      const scope = remote.legacy ? "legacy" : (remote.dir ?? "dir");
      const attribution =
        remote.signature === undefined
          ? ""
          : remote.signature.ok
            ? colors.green("  · signed")
            : colors.error("  · signature FAIL");
      console.log(
        `  ${colors.dim(remote.remote.padEnd(16))} ${tag} ${remote.manifest}  (${scope}, ${remote.filesChecked} files)${attribution}`,
      );
      if (remote.manifestReason) {
        console.log(`    ${colors.error(`↳ manifest: ${remote.manifestReason}`)}`);
      }
      if (remote.signature && !remote.signature.ok) {
        console.log(`    ${colors.error(`↳ signature: ${remote.signature.reason}`)}`);
      }
      for (const mismatch of remote.mismatches) {
        const detail = mismatch.actual
          ? `expected ${mismatch.expected}, served ${mismatch.actual}`
          : (mismatch.error ?? "mismatch");
        console.log(`    ${colors.error(`↳ ${mismatch.file}: ${detail}`)}`);
      }
    }
    for (const entry of result.entries ?? []) {
      if (entry.ok) continue;
      console.log(`  ${colors.dim(entry.remote.padEnd(16))} ${colors.error("FAIL")} entry`);
      console.log(
        `    ${colors.error(`↳ ${entry.url}: ${entry.reason ?? "verification failed"}`)}`,
      );
    }
    if (result.composition) {
      const { coherent, checks } = result.composition;
      type CompositionCheck = (typeof checks)[number];
      const violated = checks.filter((check: CompositionCheck) => check.verdict === "violated");
      const skipped = checks.filter((check: CompositionCheck) => check.verdict === "skipped");
      const holds = checks.length - violated.length - skipped.length;
      console.log(
        `  ${colors.dim("composition:")} ${coherent ? colors.green("coherent") : colors.error("incoherent")}  ${colors.dim(`${holds} hold · ${violated.length} violated · ${skipped.length} skipped`)}`,
      );
      for (const check of [...violated, ...skipped]) {
        const mark = check.verdict === "violated" ? colors.error(icons.err) : colors.yellow("!");
        const where = check.subject ? check.subject.id : check.requirement;
        const body =
          check.detail ??
          `${check.requirement}: expected ${check.expected ?? "—"}, got ${check.actual ?? "—"}`;
        console.log(`    ${mark} ${colors.dim(`[${check.plane}] ${where}`)} ${body}`);
        if (check.remediation) console.log(`      ${colors.dim("fix:")} ${check.remediation}`);
      }
      console.log();
    }
    console.log();
    if (result.status === "fail") {
      const compositionFailed = result.composition && !result.composition.coherent;
      console.log(
        colors.error(
          compositionFailed
            ? "  verify: ✗ the composition is incoherent — the violated requirements above name the realign."
            : "  verify: ✗ a published pin no longer resolves byte-for-byte — mixed-build rot (#826). Run `bos upgrade && bos deploy` to re-pin.",
        ),
      );
      console.log();
      process.exit(1);
    }
    if (result.status === "drift") {
      console.log(
        colors.yellow(
          "  verify: ⚠ behind the parent's release — advisory only, deploys proceed. Run `bos upgrade && bos deploy` to realign.",
        ),
      );
      console.log();
      return;
    }
    console.log(colors.green("  verify: ✓ every published pin resolves byte-for-byte"));
    console.log();
  },

  manifest: async (result, _ctx) => {
    console.log();
    if (result.status === "fail") {
      console.error(`[CLI] ${result.error || "release manifest resolution failed"}`);
      if (result.drift) {
        console.log();
        console.log(
          colors.error(
            `  parent release is ${result.drift.published} (published), you target ${result.drift.pinned} — run \`bos upgrade\` to realign`,
          ),
        );
      }
      console.log();
      process.exit(1);
    }
    if (result.status === "absent") {
      console.log(
        colors.yellow(
          `  ${icons.err} No release manifest resolves${result.error ? ` — ${result.error}` : ""}.`,
        ),
      );
      console.log(
        colors.dim("  Children fall back to the parent-repo tarball walk (ADR 0034 pt 7)."),
      );
      console.log();
      return;
    }
    console.log(
      `  ${colors.dim("Manifest")}  ${colors.green(result.version ?? "?")}  ${colors.dim(`(${[result.provenance, result.source, result.fromCache ? "cached" : undefined].filter(Boolean).join(", ")})`)}`,
    );
    if (result.compat) {
      for (const v of result.compat.violations) {
        console.log(`  ${colors.error("FAIL")}  ${v.message}`);
      }
      console.log();
      if (!result.compat.ok) {
        console.log(
          colors.error(
            "  manifest-compat: ✗ the workspace does not satisfy this release's compat contract — bump the framework or clear the release",
          ),
        );
        console.log();
        process.exit(1);
      }
      console.log(colors.green("  manifest-compat: ✓ workspace satisfies the release contract"));
    }
    console.log();
    return;
  },
};
