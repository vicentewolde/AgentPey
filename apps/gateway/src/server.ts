/**
 * The gateway's entrypoint (T86): one Render service, one process listening
 * on the one port Render assigns, forwarding to genuinely separate child
 * processes (three from T86, six today: web, RealOps, SignalDesk, Vitrinee, the MCP and comercios) chosen by
 * the request's own `Host` header.
 *
 * Read `hosts.ts` first — it is the map this file wires up — then
 * `env-filter.ts` for how a child ends up with only its own secrets, and
 * `proxy.ts` for why the original `Host` header survives the hop. This file
 * is the wiring between the three, plus the two policies that only make
 * sense at the process-supervision level:
 *
 * - **The gateway does not accept a single public request until every
 *   child it started is confirmed listening.** Racing a request against a child
 *   still starting up would either hang or answer `502` for no reason a
 *   person watching could tell apart from a real outage. A non-critical app
 *   that misses the window answers `503` meanwhile and joins as soon as its
 *   port answers (`R-32`): the MCP measured 46-48 s on Render on 8-oct, just
 *   past the window, and stayed down until a deploy it could also miss.
 * - **Any child exiting unexpectedly — or the gateway's own listener failing
 *   to start — brings this whole process down**, taking every other child
 *   with it rather than orphaning them. Not a respawn loop: Render already
 *   restarts a crashed service, and restarting through the same startup path
 *   above is simpler and easier to reason about than a second, bespoke retry
 *   policy living only here. The one exception is an app marked
 *   `critical: false` (Vitrinee, `C-136`, and the MCP): an app the pilot can run
 *   without stops being routed to, and the rest keeps serving.
 *
 * Not unit-tested itself, for the same reason `apps/web/src/server.ts` and
 * its siblings are not: every one of the decisions above is either already
 * covered where it is pure (`hosts.ts`, `env-filter.ts`, `proxy.ts`,
 * `supervisor.ts`), or is a real child process actually running, which the
 * package README documents verifying by running the gateway itself.
 */
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { APP_TARGETS, buildHostMap, missingEnv, resolveTarget, type AppName } from "./hosts.js";
import { memoryLine, readProcs } from "./memoria.js";
import { proxyRequest } from "./proxy.js";

/**
 * Proxies in front of this process that append to `X-Forwarded-For` (`GATEWAY_TRUSTED_PROXY_HOPS`). Unset or invalid
 * means 0: the socket's peer is the client. On Render set it to 1 (2 behind Cloudflare), or every visitor shares the
 * balancer's address and per-address limits collapse into one bucket.
 */
const parsedHops = Number.parseInt(process.env.GATEWAY_TRUSTED_PROXY_HOPS ?? "", 10);
const TRUSTED_PROXY_HOPS = Number.isInteger(parsedHops) && parsedHops >= 0 && parsedHops <= 5 ? parsedHops : 0;
import { spawnApp, waitForLateApp, waitForPort } from "./supervisor.js";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const TSX_BIN = resolve(REPO_ROOT, "node_modules/.bin/tsx");
/**
 * How long a critical app is waited for before the gateway listens. 45 s until 17-oct: on Render's single CPU the
 * five children compile with tsx at the same time, and that day `web` missed 45 s on four deploys in a row ("nothing
 * answered on 127.0.0.1:4101"). The deploy then failed and Render kept the previous version live, so a code change
 * would not have reached production without anyone noticing. The wait ends as soon as the port answers, so the
 * longer limit only lengthens a failure, and Render serves the previous version meanwhile (`P-21`). Each app's
 * startup time is logged to keep the margin visible.
 */
const READY_TIMEOUT_MS = 120_000;
/** A non-critical app keeps the old window: past it, it joins late (`R-32`) instead of holding the others back. */
const NON_CRITICAL_READY_TIMEOUT_MS = 45_000;
/** How long a non-critical app that missed the window above is still waited for, while the others already serve (`R-32`). */
const LATE_READY_TIMEOUT_MS = 5 * 60_000;
const PORT = Number(process.env.PORT ?? 8080);

const vitrineeHost = process.env.GATEWAY_VITRINEE_HOST ?? "vitrinee.agentpey.com";
/** `-tienda.agentpey.com`: stores named in the first level (`<slug>-tienda.agentpey.com`); unset, only `<slug>.<vitrineeHost>`. */
const storeHostSuffix = process.env.VITRINEE_STORE_HOST_SUFFIX;
const hostMap = buildHostMap({
  agentpeyHost: process.env.GATEWAY_AGENTPEY_HOST ?? "agentpey.com",
  realopsHost: process.env.GATEWAY_REALOPS_HOST ?? "realops.agentpey.com",
  signaldeskHost: process.env.GATEWAY_SIGNALDESK_HOST ?? "signaldesk.agentpey.com",
  vitrineeHost,
  mcpHost: process.env.GATEWAY_MCP_HOST ?? "mcp.agentpey.com",
  comerciosHost: process.env.GATEWAY_COMERCIOS_HOST ?? "panel.agentpey.com",
});

/**
 * An app whose required secrets are not set is not started (T102, `C-136`).
 * Only Vitrinee declares any: until its secrets are loaded in Render, its host
 * answers `503` and the other three run exactly as before, instead of the
 * whole service crash-looping on a child that could never start.
 */
const toStart = APP_TARGETS.filter((target) => {
  const missing = missingEnv(target, process.env);
  if (missing.length > 0) {
    process.stdout.write(`gateway: not starting ${target.name}, missing ${missing.join(", ")}\n`);
  }
  return missing.length === 0;
});
const startedAt = Date.now();
const spawned = toStart.map((target) => spawnApp(target, REPO_ROOT, TSX_BIN, process.env));
const secondsSinceStart = (): string => ((Date.now() - startedAt) / 1000).toFixed(1);
/** The apps that are up and may be routed to. A non-critical app that exits leaves this set. */
const running = new Set<AppName>();
/** The apps whose process has exited: never routed to after this, late or not. */
const exited = new Set<AppName>();
/** Non-critical apps the gateway is still waiting for after the startup window (`R-32`). */
const lateWaiting = new Set<AppName>();

// Assigned once the server below is actually listening. `shutdown` has to
// tolerate it still being `undefined` — a signal can arrive at any time,
// including the gap while the three children are still starting up.
let server: Server | undefined;
let shuttingDown = false;

/**
 * Kills every child, closes the gateway's own listener, and exits.
 *
 * **Found running this locally, not by reading:** an earlier version killed
 * the children on `SIGTERM` and never called `process.exit()` itself — Node
 * has nothing else keeping the event loop alive once the last child is gone
 * and the server is closed, so the process should exit on its own, but it did
 * not, and sat there as a zombie until something sent `SIGKILL`. Calling
 * `process.exit()` with no argument here, rather than a hardcoded status,
 * exits with whatever `process.exitCode` already is — `0` for a plain signal,
 * or the `1` the child-exit handler below sets before calling this.
 */
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  process.stdout.write(`gateway: ${signal} received, stopping the apps\n`);
  for (const { child } of spawned) child.kill();
  server?.close();
  process.exit();
}
// Memory per app every 15 minutes (memoria.ts): Render only shows the whole service's total.
const MEMORY_LOG_MS = Number(process.env.GATEWAY_MEMORY_LOG_MS ?? 15 * 60_000);
if (MEMORY_LOG_MS > 0) {
  setInterval(() => {
    const line = memoryLine(process.pid, spawned.filter(({ target }) => !exited.has(target.name)).map(({ target, child }) => ({ name: target.name, pid: child.pid })), readProcs());
    if (line !== undefined) process.stdout.write(`gateway: ${line}\n`);
  }, MEMORY_LOG_MS).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

for (const { target, child } of spawned) {
  child.on("exit", (code, signal) => {
    exited.add(target.name);
    if (shuttingDown) return;
    if (!target.critical) {
      // A merchant the pilot can run without (T102, `C-136`): it stops being
      // routed to, and the rest of the pilot keeps serving.
      running.delete(target.name);
      process.stderr.write(
        `gateway: ${target.name} exited (code ${String(code)}, signal ${String(signal)}); its host answers 503 until the next deploy\n`,
      );
      return;
    }
    // Crash together, on purpose — see this file's own docstring.
    process.stderr.write(
      `gateway: ${target.name} exited unexpectedly (code ${String(code)}, signal ${String(signal)}) — exiting so the whole service restarts\n`,
    );
    process.exitCode = 1;
    shutdown("a child's own exit");
  });
}

process.stdout.write(`gateway: waiting for ${toStart.map((target) => `${target.name}:${target.port}`).join(", ")}...\n`);
await Promise.all(
  toStart.map(async (target) => {
    try {
      await waitForPort(target.port, target.critical ? READY_TIMEOUT_MS : NON_CRITICAL_READY_TIMEOUT_MS);
      // The child can exit between its port answering and this line running.
      if (!exited.has(target.name)) {
        running.add(target.name);
        process.stdout.write(`gateway: ${target.name} up after ${secondsSinceStart()} s\n`);
      }
    } catch (error) {
      // A critical app that never came up fails the deploy, as before; through `shutdown()`, so the children that did
      // start are not left orphaned (they were, when this rejection reached the top-level await on its own).
      if (target.critical) {
        process.stderr.write(`gateway: ${target.name} did not come up: ${error instanceof Error ? error.message : String(error)}; exiting\n`);
        process.exitCode = 1;
        shutdown("a critical app did not start");
        return;
      }
      process.stderr.write(`gateway: ${target.name} did not come up yet; its host answers 503 while the gateway keeps waiting for it\n`);
      lateWaiting.add(target.name);
      void waitForLateApp(target.port, { timeoutMs: LATE_READY_TIMEOUT_MS, isAlive: () => !exited.has(target.name) && !shuttingDown })
        .then((up) => {
          if (up && !exited.has(target.name) && !shuttingDown) {
            running.add(target.name);
            process.stdout.write(`gateway: ${target.name} came up late, after ${secondsSinceStart()} s; now routed to\n`);
          } else if (!exited.has(target.name) && !shuttingDown) {
            process.stderr.write(`gateway: ${target.name} never came up; its host answers 503 until the next deploy\n`);
          }
        })
        // A non-critical app must never take the gateway down, not even through an unexpected rejection here.
        .catch((lateError: unknown) => process.stderr.write(`gateway: waiting for ${target.name} failed: ${String(lateError)}\n`))
        .finally(() => lateWaiting.delete(target.name));
    }
  }),
);
process.stdout.write(`gateway: up: ${[...running].join(", ")}\n`);

server = createServer((req, res) => {
  const target = resolveTarget(hostMap, req.headers.host, vitrineeHost, req.url, storeHostSuffix);
  if (target === undefined) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end(`no app is configured for host "${req.headers.host ?? ""}"\n`);
    return;
  }
  if (!running.has(target.name)) {
    // Still being waited for (`R-32`): it is usually seconds away, not a deploy away.
    const retryAfter = lateWaiting.has(target.name) ? "10" : "300";
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8", "retry-after": retryAfter });
    res.end(`${target.name} is not running on this deployment\n`);
    return;
  }
  proxyRequest(req, res, { host: "127.0.0.1", port: target.port }, { trustedProxyHops: TRUSTED_PROXY_HOPS });
});

/**
 * Also found running this locally: with no handler here, a bind failure
 * (`EADDRINUSE`, most likely) crashed only this process — the three children,
 * already spawned and already listening on their own ports, were left
 * running with nothing left to route to them. `shutdown()` is the same path
 * a child's own unexpected exit already takes, so a failure here kills them
 * too instead of orphaning them.
 */
server.on("error", (error) => {
  process.stderr.write(`gateway: could not listen on :${PORT}: ${error.message}\n`);
  process.exitCode = 1;
  shutdown("failed to start listening");
});

server.listen(PORT, () => {
  process.stdout.write(`gateway: listening on :${PORT}\n`);
  for (const [host, target] of hostMap) process.stdout.write(`  ${host} -> ${target.name} (:${target.port})\n`);
});
