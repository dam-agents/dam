// TEST_OVERVIEW: A browser downloads an Agent's file by an address with a ticket. Asking for it checks the caller and the file; opening it streams the runtime's bytes as an attachment, as long as the person may still read the Agent. A runtime from before raw downloads is told apart from a missing file.
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { Authenticated, FileDownloadTicket } from "api-server-api";
import type { ApiVariables } from "../../apps/api-server/deps.js";
import {
  createFileDownloadProxy,
  FILE_TICKET_DOWNLOAD_PATH,
} from "../../apps/api-server/agent-proxies/file-download-proxy.js";
import { createFileDownloadTickets } from "../../apps/api-server/agent-proxies/file-download-tickets.js";
import { createTransferBudget } from "../../core/transfer-budget.js";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import {
  signedIn,
  signedInRequest,
  userKeyCaller,
  type AccessWorld,
} from "../helpers/caller-context.js";

const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

const BYTES = Buffer.alloc(1024 * 1024, "x");

const runtimeWithFile: RequestListener = (req, res) => {
  if (!req.url?.endsWith("path=out%2Fdata.csv"))
    return void res
      .writeHead(404, { "content-type": "application/json" })
      .end('{"error":"file not found"}');
  if (req.headers.range)
    return void res
      .writeHead(206, { "content-range": "bytes 1-2/3" })
      .end(`${req.headers.range} ${req.headers["if-range"]}`);
  res.writeHead(200, {
    "content-length": BYTES.length,
    "content-type": "text/html",
  });
  res.end(req.method === "HEAD" ? undefined : BYTES);
};

async function proxyApp(
  runtime: RequestListener,
  opts: {
    world?: AccessWorld;
    caller?: Authenticated;
    mayStillRead?: () => boolean;
  } = {},
) {
  const server = createServer(runtime);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const proxy = createFileDownloadProxy({
    namespace: "ns",
    ensureReady: async () => undefined,
    budget: createTransferBudget({
      bytesPerSecond: 1024 ** 3,
      maxConcurrent: 1,
      maxPerHolder: 1,
      waitMs: 500,
    }),
    tickets: createFileDownloadTickets({ held: createMemoryTtlStore(60_000) }),
    mayStillRead: async () => opts.mayStillRead?.() ?? true,
    upstreamBase: () =>
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  });
  const app = new Hono<{ Variables: ApiVariables }>();
  app.get(FILE_TICKET_DOWNLOAD_PATH, proxy.byTicket);
  app.use(
    "*",
    signedInRequest(opts.caller ?? signedIn("someone"), opts.world ?? {}),
  );
  app.post("/api/agents/:id/files/download-ticket", proxy.ticket);
  return {
    app,
    ask: (path: string) =>
      app.request(
        `/api/agents/a1/files/download-ticket?${new URLSearchParams({ path })}`,
        { method: "POST" },
      ),
  };
}

describe("raw file download proxy", () => {
  // TEST_SCENARIO: the budget has one place, so the later downloads only run when a finished and an abandoned download both give theirs back.
  it("streams the file by ticket, resumes it, and gives its place back", async () => {
    const { app, ask } = await proxyApp(runtimeWithFile);
    const { url, sizeBytes } = (await (
      await ask("out/data.csv")
    ).json()) as FileDownloadTicket;
    expect(sizeBytes).toBe(BYTES.length);

    const whole = await app.request(url);
    expect(whole.headers.get("content-type")).toBe("application/octet-stream");
    expect(whole.headers.get("content-disposition")).toContain(
      'attachment; filename="data.csv"',
    );
    expect(Buffer.from(await whole.arrayBuffer()).equals(BYTES)).toBe(true);

    await (await app.request(url)).body!.cancel();

    const rest = await app.request(url, {
      headers: { Range: "bytes=1-", "If-Range": '"v1"' },
    });
    expect(rest.status).toBe(206);
    expect(rest.headers.get("content-range")).toBe("bytes 1-2/3");
    expect(await rest.text()).toBe('bytes=1- "v1"');
  });

  // TEST_SCENARIO: an address with a ticket works without a sign-in, so it must not outlive what it was given for: a person who lost access, or a key, which can be revoked while the address still works.
  it("refuses a ticket nobody holds, a person who lost access, and a key that asks for one", async () => {
    let allowed = true;
    const { app, ask } = await proxyApp(runtimeWithFile, {
      mayStillRead: () => allowed,
    });
    const { url } = (await (
      await ask("out/data.csv")
    ).json()) as FileDownloadTicket;
    allowed = false;
    expect((await app.request(url)).status).toBe(401);
    expect(
      (await app.request(`${FILE_TICKET_DOWNLOAD_PATH}?ticket=fdt_x`)).status,
    ).toBe(401);

    const withKey = await proxyApp(runtimeWithFile, {
      caller: userKeyCaller(["sessions:manage"], "someone"),
    });
    expect((await withKey.ask("out/data.csv")).status).toBe(403);
  });

  it("tells a missing file, a hidden agent and an outdated runtime apart", async () => {
    const { ask } = await proxyApp(runtimeWithFile);
    const missing = await ask("gone.csv");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: "not-found" });

    const hidden = await proxyApp(runtimeWithFile, {
      world: { ownerOf: () => "owner" },
    });
    expect((await hidden.ask("out/data.csv")).status).toBe(404);

    const old = await proxyApp((_req, res) => void res.writeHead(404).end());
    const outdated = await old.ask("out/data.csv");
    expect(outdated.status).toBe(501);
    expect(await outdated.json()).toMatchObject({ error: "agent-outdated" });
  });
});
