/**
 * REVISION-29DIC WEB-01: serveStatic stats a path but never checks it is a file, so a request for a real directory
 * under apps/web/public crashes the process with an unhandled EISDIR. `serveStatic` is not exported and server.ts
 * listens at import, so the real server is started as a child process on 127.0.0.1 with a minimal environment (no
 * secrets) and the crash is observed as the child exiting.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { request } from "node:http";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const WEB_DIR = fileURLToPath(new URL("..", import.meta.url));
const TSX = fileURLToPath(new URL("../../../node_modules/.bin/tsx", import.meta.url));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

interface Answer {
  readonly status: number;
  readonly body: string;
}

function get(port: number, path: string): Promise<Answer | "no-answer"> {
  return new Promise((resolve) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET", timeout: 4000 }, (res) => {
      let body = "";
      res.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      res.on("error", () => resolve("no-answer"));
      res.on("aborted", () => resolve("no-answer"));
    });
    req.on("error", () => resolve("no-answer"));
    req.on("timeout", () => {
      req.destroy();
      resolve("no-answer");
    });
    req.end();
  });
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("apps/web static file serving (REVISION-29DIC)", () => {
  let port = 0;
  let child: ChildProcess | undefined;
  let exited = false;

  async function startServer(): Promise<void> {
    port = await freePort();
    exited = false;
    child = spawn(TSX, ["src/server.ts"], {
      cwd: WEB_DIR,
      env: { PATH: process.env.PATH ?? "", PORT: String(port), NODE_ENV: "test" },
      stdio: "ignore",
    });
    child.once("exit", () => {
      exited = true;
    });
    for (let i = 0; i < 100 && !exited; i += 1) {
      const probe = await get(port, "/does-not-exist-probe");
      if (probe !== "no-answer") return;
      await sleep(250);
    }
    throw new Error("the web server did not start in time");
  }

  beforeAll(startServer, 60_000);
  afterAll(() => {
    child?.kill("SIGKILL");
  });

  for (const directory of ["/brand", "/img", "/ucp", "/resolve"]) {
    it.fails(`GET ${directory} (a directory) answers 404 and the process survives (REVISION-29DIC WEB-01)`, async () => {
      if (exited) await startServer();
      const answer = await get(port, directory);
      await sleep(500);
      expect(exited).toBe(false);
      expect(answer).not.toBe("no-answer");
      expect(answer === "no-answer" ? 0 : answer.status).toBe(404);
    }, 90_000);
  }

  it("a request that climbs out of the public directory never serves a file outside it", async () => {
    if (exited) await startServer();
    for (const path of ["/../package.json", "/%2e%2e/package.json", "/..%2f..%2fpackage.json", "/brand/../../package.json"]) {
      const answer = await get(port, path);
      if (answer !== "no-answer") {
        expect(answer.body).not.toContain("@agentpey/web");
      }
    }
  }, 60_000);

  it("an unknown path answers a typed 404", async () => {
    if (exited) await startServer();
    const answer = await get(port, "/no-such-file.html");
    expect(answer).not.toBe("no-answer");
    if (answer !== "no-answer") {
      expect(answer.status).toBe(404);
      expect(answer.body).toContain("NotFound");
    }
  }, 60_000);
});
