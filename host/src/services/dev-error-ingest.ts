import { createHeadScriptInjector } from "./head-injector";

export const devErrorIngestEnabled = (): boolean => process.env.BOS_DEV_ERROR_INGEST === "1";

const MESSAGE_LIMIT = 2048;

const CLIENT_SCRIPT = `(function () {
  if (window.__BOS_DEV_ERROR_REPORT__) return;
  window.__BOS_DEV_ERROR_REPORT__ = true;
  var counts = Object.create(null);
  var timers = Object.create(null);
  var LIMIT = ${MESSAGE_LIMIT};
  function truncate(value) {
    if (typeof value !== "string") return undefined;
    return value.length > LIMIT ? value.slice(0, LIMIT) : value;
  }
  function stringify(value) {
    if (typeof value === "string") return value;
    try { return JSON.stringify(value); } catch (e) { return String(value); }
  }
  function toParts(args) {
    var parts = [];
    for (var i = 0; i < args.length; i++) {
      var argument = args[i];
      parts.push(argument instanceof Error ? String(argument.message) : stringify(argument));
    }
    return parts;
  }
  function report(source, message, stack) {
    if (!message) return;
    var key = source + ":" + message;
    counts[key] = (counts[key] || 0) + 1;
    if (timers[key]) return;
    timers[key] = setTimeout(function () {
      timers[key] = null;
      var count = counts[key];
      counts[key] = 0;
      try {
        var traceMeta = null;
        // TODO(#1997): the harness evaluates this script without a document; when it stubs one, drop the guard.
        try { traceMeta = document.querySelector('meta[name="bos-request-id"]'); } catch (e) {}
        fetch("/__bos/dev-errors", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            url: truncate(location.href),
            message: truncate(String(message)),
            stack: truncate(stack),
            source: source,
            requestId: traceMeta && traceMeta.content || undefined,
            count: count > 1 ? count : undefined
          })
        }).catch(function () {});
      } catch (e) {}
    }, 1000);
  }
  window.addEventListener("error", function (event) {
    var target = event.target;
    if (target && target !== window && target.tagName) {
      var resourceUrl = target.src || target.href || "";
      report("resource", String(target.tagName).toLowerCase() + " failed to load" + (resourceUrl ? ": " + resourceUrl : ""));
      return;
    }
    var error = event.error || null;
    report("error", (error && error.message) || event.message, error && error.stack);
  }, true);
  window.addEventListener("unhandledrejection", function (event) {
    var reason = event.reason;
    report("unhandledrejection", reason && reason.message ? reason.message : stringify(reason), reason && reason.stack);
  });
  var originalConsoleError = console.error.bind(console);
  console.error = function () {
    var parts = toParts(arguments);
    var error = arguments[0] instanceof Error ? arguments[0] : null;
    report("console", parts.join(" "), error && error.stack);
    originalConsoleError.apply(null, arguments);
  };
  var originalConsoleWarn = console.warn.bind(console);
  console.warn = function () {
    report("warn", toParts(arguments).join(" "));
    originalConsoleWarn.apply(null, arguments);
  };
  if (console.info) {
    var originalConsoleInfo = console.info.bind(console);
    console.info = function () {
      report("info", toParts(arguments).join(" "));
      originalConsoleInfo.apply(null, arguments);
    };
  }
  if (console.debug) {
    var originalConsoleDebug = console.debug.bind(console);
    console.debug = function () {
      report("debug", toParts(arguments).join(" "));
      originalConsoleDebug.apply(null, arguments);
    };
  }
})();`;

export function devErrorScriptHtml(nonce?: string): string {
  const nonceAttr = nonce ? ` nonce="${nonce}"` : "";
  return `<script${nonceAttr} data-bos-dev-error-reporter>${CLIENT_SCRIPT}</script>`;
}

export function devErrorStreamTransform(nonce?: string): TransformStream<Uint8Array, Uint8Array> {
  if (!devErrorIngestEnabled()) return new TransformStream();
  return createHeadScriptInjector(devErrorScriptHtml(nonce));
}
