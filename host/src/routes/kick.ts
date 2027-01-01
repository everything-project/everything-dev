import { Hono } from "hono";
import { notifySnapshotWatchWake } from "../services/snapshot-watch";

/**
 * The publish→host advisory kick (#1828): wakes the snapshot watch between
 * ticks so a confirmed publish becomes visible immediately. Advisory only —
 * the endpoint carries no bytes and the watch's verification is untouched;
 * a host without an active watch answers ok and the poll floor remains.
 */
export function createKickRoute(): Hono {
  const app = new Hono();
  app.post("/__bos/kick", (c) => {
    notifySnapshotWatchWake();
    return c.json({ ok: true });
  });
  return app;
}
