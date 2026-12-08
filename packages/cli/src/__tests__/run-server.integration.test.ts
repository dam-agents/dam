import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Agent } from "api-server-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { makeAgent, startFakeApiServer } from "./fake-api-server.js";
import { runDam } from "./run-dam.js";
import { signInEnv, writeSavedSignIns } from "./saved-sign-ins.js";

/**
 * TEST_OVERVIEW: `dam run get` and `dam run cancel` given `--server` send
 * every request to that server — the version probe, the agent lookup and the
 * ACP connection — and none to the active one (#6064). `run` and its
 * subcommands each declare `--server`; the subcommand's flag must reach the
 * subcommand, not the parent.
 */

interface Fixture {
  url: string;
  requests: string[];
  frames: string[];
  close: () => Promise<void>;
}

async function startServer(agents: Agent[]): Promise<Fixture> {
  const requests: string[] = [];
  const frames: string[] = [];
  const fixture = await startFakeApiServer({
    agents: {
      list: async () => agents,
      get: async (id) => agents.find((a) => a.id === id) ?? null,
    },
    onRequest: (req) => {
      requests.push(req.url ?? "");
      return false;
    },
  });

  const wss = new WebSocketServer({ noServer: true });
  fixture.server.on("upgrade", (req, socket, head) => {
    requests.push(req.url ?? "");
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("message", (data) => {
        const frame = JSON.parse(String(data)) as {
          id?: number;
          method?: string;
        };
        frames.push(frame.method ?? "");
        if (frame.id === undefined) return;
        const result =
          frame.method === "platform/runResult" ? { status: "pending" } : {};
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }));
      });
    });
  });

  return {
    url: fixture.url,
    requests,
    frames,
    close: async () => {
      wss.close();
      await fixture.close();
    },
  };
}

describe("dam run get/cancel --server (integration)", () => {
  let home: string;
  let prod: Fixture | undefined;
  let dev: Fixture | undefined;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "dam-runserver-"));
    prod = await startServer([]);
    dev = await startServer([
      makeAgent({ id: "agent-0000000000000042", name: "dev-agent" }),
    ]);
    await writeSavedSignIns(
      home,
      [{ host: prod.url }, { host: dev.url }],
      prod.url,
    );
  });

  afterEach(async () => {
    try {
      await Promise.allSettled([prod?.close(), dev?.close()]);
    } finally {
      prod = undefined;
      dev = undefined;
      if (home) await rm(home, { recursive: true, force: true });
    }
  });

  /** TEST_SCENARIO: the agent lives only on the saved server that is not active; `run get --server` finds it there and reads its run result there. */
  it("run get looks the agent up and reads the run on --server", async () => {
    const r = await runDam(
      ["run", "get", "dev-agent", "sess-1", "--server", dev!.url, "--json"],
      signInEnv(home),
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ status: "pending" });
    expect(dev!.requests).toContain(
      "/api/agents/agent-0000000000000042/acp?token=saved-access",
    );
    expect(dev!.frames).toContain("platform/runResult");
    expect(prod!.requests).toEqual([]);
  });

  /** TEST_SCENARIO: `run cancel --server` sends the lookup and the cancel to that server, and nothing to the active one. */
  it("run cancel looks the agent up and cancels on --server", async () => {
    const r = await runDam(
      ["run", "cancel", "dev-agent", "sess-1", "--server", dev!.url],
      signInEnv(home),
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toBe("cancel sent\n");
    await vi.waitFor(() => expect(dev!.frames).toContain("session/cancel"));
    expect(prod!.requests).toEqual([]);
  });
});
