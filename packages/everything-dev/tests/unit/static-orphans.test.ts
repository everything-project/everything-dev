import { describe, expect, it } from "vitest";
import { staticSlotOrphansOf } from "../../src/services/processes/static-orphans";

const WORKSPACE = "/tmp/workspace";

const ps = (rows: string[]) => async () => rows.join("\n");

describe("staticSlotOrphansOf (#1917)", () => {
  it("finds a reparented static-slot server serving this workspace", async () => {
    const orphans = await staticSlotOrphansOf(WORKSPACE, {
      listProcessLines: ps([
        "  101     1 node /x/packages/every-plugin/bin/every-plugin-static.mjs --dir /tmp/workspace/plugins/ai/dist --port 4011 --name ai",
        "    1  9000 /sbin/launchd",
      ]),
      pidAlive: () => false,
    });
    expect(orphans).toHaveLength(1);
    expect(orphans[0]).toMatchObject({
      pid: 101,
      port: 4011,
      dir: "/tmp/workspace/plugins/ai/dist",
    });
  });

  it("ignores a static-slot server whose session parent is still alive", async () => {
    const orphans = await staticSlotOrphansOf(WORKSPACE, {
      listProcessLines: ps([
        "  202 4242 node /x/every-plugin-static.mjs --dir /tmp/workspace/plugins/ai/dist --port 4011",
      ]),
      pidAlive: (pid) => pid === 4242,
    });
    expect(orphans).toHaveLength(0);
  });

  it("ignores static-slot servers outside the workspace and other processes", async () => {
    const orphans = await staticSlotOrphansOf(WORKSPACE, {
      listProcessLines: ps([
        "  303     1 node /x/every-plugin-static.mjs --dir /tmp/other/plugins/ai/dist --port 4011",
        "  404     1 node /x/some-other-server.mjs --dir /tmp/workspace/plugins/ai/dist --port 4011",
        "  505     1 node /x/every-plugin-static.mjs --dir /tmp/workspace-core/ai/dist --port 4011",
      ]),
      pidAlive: () => false,
    });
    expect(orphans).toHaveLength(0);
  });

  it("treats a dead parent pid as orphaned even when it is not pid 1", async () => {
    const orphans = await staticSlotOrphansOf(WORKSPACE, {
      listProcessLines: ps([
        "  606 9191 node /x/every-plugin-static.mjs --dir /tmp/workspace/plugins/ai/dist --port 4011",
      ]),
      pidAlive: () => false,
    });
    expect(orphans).toHaveLength(1);
    expect(orphans[0]?.pid).toBe(606);
  });

  it("survives a ps failure and returns nothing", async () => {
    const orphans = await staticSlotOrphansOf(WORKSPACE, {
      listProcessLines: async () => {
        throw new Error("ps unavailable");
      },
    });
    expect(orphans).toHaveLength(0);
  });
});
