import { type Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
  type ClientEventType,
  clampClientEvent,
  isClientEventType,
  recordClientEvent,
} from "../services/client-events";
import {
  recentCompositionEvents,
  recordCompositionEvent,
  subscribeCompositionEvents,
} from "../services/composition-events";

const replayAfterId = (header: string | undefined): number | undefined => {
  const parsed = Number.parseInt(header ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const MAX_CLIENT_EVENT_BODY_BYTES = 2048;
const MAX_STACK_CHARS = 1024;

const parseClientEvent = async (
  c: Context,
): Promise<{ type: ClientEventType; route: string; signature: string; stack?: string } | null> => {
  const raw = await c.req.arrayBuffer();
  if (raw.byteLength === 0 || raw.byteLength > MAX_CLIENT_EVENT_BODY_BYTES) return null;
  try {
    const body = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
    const type = typeof body.type === "string" ? body.type : "";
    const route = typeof body.route === "string" ? body.route : "";
    const signature = typeof body.signature === "string" ? body.signature : "";
    const stack =
      typeof body.stack === "string" && body.stack.length > 0
        ? body.stack.slice(0, MAX_STACK_CHARS)
        : undefined;
    if (!isClientEventType(type) || !route.startsWith("/") || signature.length === 0) return null;
    return { type, route, signature, stack };
  } catch {
    return null;
  }
};

export function createCompositionEventsRoute(): Hono {
  const app = new Hono();
  app.post("/composition-events", async (c: Context) => {
    const parsed = await parseClientEvent(c);
    if (!parsed) return c.body(null, 400);
    const event = clampClientEvent(parsed);
    recordClientEvent(event);
    if (process.env.NODE_ENV !== "production") {
      recordCompositionEvent("dev-error", event.route, event.signature, {
        devError: {
          url: event.route,
          message: event.signature,
          stack: parsed.stack,
          source: "error",
        },
      });
    }
    return c.body(null, 204);
  });
  app.get("/composition-events", (c: Context) =>
    streamSSE(c, async (stream) => {
      let lastEventId = replayAfterId(c.req.header("last-event-id")) ?? 0;
      for (const event of recentCompositionEvents(lastEventId || undefined)) {
        await stream.writeSSE({
          event: "composition-event",
          data: JSON.stringify(event),
          id: String(event.id),
        });
        lastEventId = event.id;
      }
      await stream.writeSSE({ event: "composition-events-ready", data: String(lastEventId) });
      const unsubscribe = subscribeCompositionEvents((event) => {
        void stream
          .writeSSE({
            event: "composition-event",
            data: JSON.stringify(event),
            id: String(event.id),
          })
          .then(() => {
            lastEventId = Math.max(lastEventId, event.id);
          })
          .catch(() => {});
      });
      const heartbeat = setInterval(() => {
        void stream.writeSSE({ event: "ping", data: String(lastEventId) }).catch(() => {});
      }, 15_000);
      stream.onAbort(() => {
        unsubscribe();
        clearInterval(heartbeat);
      });
      await new Promise<never>(() => {});
    }),
  );
  return app;
}
