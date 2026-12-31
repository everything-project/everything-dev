/**
 * Minimal repro attempt: hookHandler first-call behavior after warming more
 * URLs than the spine's verified-cache capacity (128). Registry-free — pure
 * data URLs. If the empty-200 flake reproduces here, it's a spine finding;
 * if not, it's specific to the registry leg's fetch path.
 */
import { Effect } from "effect";
import { makeStandaloneSpine } from "../../../../../../packages/every-plugin/src/remote-runtime/integrity-spine.ts";
import { createHash } from "node:crypto";

const spine = makeStandaloneSpine();
const count = 200;
const urls: string[] = [];
const bytesBySri = new Map<string, Uint8Array>();

for (let i = 0; i < count; i++) {
  const bytes = new TextEncoder().encode(`payload-${i}-` + "x".repeat(50 + (i % 7) * 13));
  const sri = `sha384-${createHash("sha384").update(bytes).digest("base64")}`;
  const url = `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;
  urls.push(url);
  bytesBySri.set(sri, bytes);
  await Effect.runPromise(spine.pin(url, sri));
}

for (const url of urls) {
  const sri = [...bytesBySri.keys()].find((k) => url.includes(Buffer.from(k.replace("sha384-", ""), "base64").toString("base64").slice(0, 4)));
  void sri;
}
// warm in order using the sri map
const sriByUrl = new Map<string, string>();
for (const url of urls) {
  const bytes = Buffer.from(url.split(",")[1], "base64");
  const sri = `sha384-${createHash("sha384").update(new Uint8Array(bytes)).digest("base64")}`;
  sriByUrl.set(url, sri);
  await Effect.runPromise(spine.warm(url, sri));
}

for (const [label, index] of [["first-warmed(0)", 0], ["index 120", 120], ["index 150", 150], ["last-warmed(199)", 199]] as const) {
  const url = urls[index];
  const response = await spine.hookHandler(url);
  const bytes = new Uint8Array(await response!.arrayBuffer());
  const expected = bytesBySri.get(sriByUrl.get(url)!)!;
  const ok = bytes.byteLength === expected.byteLength && bytes.every((b, i) => b === expected[i]);
  console.log(`${label}: status=${response!.status} bytes=${bytes.byteLength}/${expected.byteLength} match=${ok}`);
}
