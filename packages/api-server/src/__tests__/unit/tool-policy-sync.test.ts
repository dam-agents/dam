// TEST_OVERVIEW: the api-server keeps the OPA sidecar's copy of the tool rules in step with the database. It pushes the full data on start and every period, and on every change with a new data version, larger than every earlier one. The gate refuses a decision from a version older than the last change, from a sidecar with no data, or from one it cannot reach; a sidecar that restarted empty is filled again, at once when a decision finds it empty and at the latest on the next period. A failed push is tried again shortly. Each scenario runs the chart's policy in a real OPA.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GrantedConnection } from "../../modules/connections/domain/tool-access.js";
import type { Connection, ToolMode } from "api-server-api";
import { createOpaClient } from "../../modules/tool-policy/infrastructure/opa-client.js";
import {
  createOpaToolDecisions,
  TOOL_ACCESS_DATA_PATH,
} from "../../modules/tool-policy/infrastructure/opa-tool-decisions.js";
import {
  createToolPolicySync,
  type ToolPolicySync,
} from "../../modules/tool-policy/services/tool-policy-sync.js";
import {
  startOpa,
  toolAccessDataOfGrants,
  type RunningOpa,
} from "../helpers/opa.js";

const HOST = "mcp.example.com";

function grantOf(mode: ToolMode): GrantedConnection {
  const connection = {
    id: "conn-a",
    ownerId: "owner",
    templateId: "custom",
    name: "Notes",
    inputs: {},
    auth: {
      kind: "oauth",
      clientId: "cid",
      scopes: [],
      accessTokenRef: { storeId: "test", path: "a", field: "access_token" },
    },
    contributions: [
      {
        kind: "egress-inject",
        host: HOST,
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
      { kind: "mcp-entry", name: "notes", url: `https://${HOST}/mcp` },
    ],
    toolAccess: { mode, tools: null, listedAt: null, listError: null },
  } as unknown as Connection;
  return { connection, toolAccess: null, channels: null };
}

const write = {
  agent: "agent-1",
  connection: "conn-a",
  host: HOST,
  tool: "notes_write",
  operations: [],
  people: null,
};

const running: RunningOpa[] = [];
const syncs: ToolPolicySync[] = [];
afterEach(async () => {
  for (const sync of syncs.splice(0)) sync.stop();
  for (const opa of running.splice(0)) await opa.stop();
});

async function world(
  opts: {
    put?: (put: () => Promise<void>) => Promise<void>;
    now?: () => number;
    everyMs?: number;
  } = {},
) {
  let opa = await startOpa();
  running.push(opa);
  let mode: ToolMode = "needs-approval";
  const client = createOpaClient({ url: opa.url, timeoutMs: 1_000 });
  const pushed: number[] = [];
  const sync = createToolPolicySync({
    data: {
      read: async () =>
        toolAccessDataOfGrants({ "agent-1": [grantOf(mode)] }, () => undefined),
    },
    store: {
      put: async (document) => {
        const put = async () => {
          await client.putData(TOOL_ACCESS_DATA_PATH, document);
          pushed.push((document as { version: number }).version);
        };
        await (opts.put ? opts.put(put) : put());
      },
    },
    log: () => {},
    retryMs: 20,
    everyMs: opts.everyMs ?? 60_000,
    ...(opts.now ? { now: opts.now } : {}),
  });
  syncs.push(sync);
  const decisions = createOpaToolDecisions({
    opa: client,
    requiredVersion: sync.required,
    refill: sync.refill,
  });
  const verdict = async () => {
    const decision = await decisions.decide(write);
    return decision.kind === "decided" ? decision.verdict : decision.kind;
  };
  return {
    sync,
    pushed,
    verdict,
    setMode: (next: ToolMode) => {
      mode = next;
    },
    async restartOpa() {
      const port = Number(new URL(opa.url).port);
      await opa.stop();
      opa = await startOpa({ port });
      running.push(opa);
    },
  };
}

describe("the tool policy sync", () => {
  // TEST_SCENARIO: until a push lands nothing is decided; the start pushes the full data with a new version, and the policy decides from it.
  it("fills the sidecar on start", async () => {
    const w = await world();
    expect(await w.verdict()).toBe("undecided");
    await w.sync.start();
    expect(w.pushed.at(-1)).toBe(w.sync.required());
    expect(await w.verdict()).toBe("ask");
  });

  // TEST_SCENARIO: the owner sets the Connection to read only. The change reaches the sidecar with a new, larger version, and the next decision follows it.
  it("pushes a change with a new version", async () => {
    const w = await world();
    await w.sync.start();
    const before = w.sync.required();
    w.setMode("read-only");
    await w.sync.changed();
    expect(w.sync.required()).toBeGreaterThan(before);
    expect(w.pushed).toEqual([before, w.sync.required()]);
    expect(await w.verdict()).toBe("deny");
  });

  // TEST_SCENARIO: while the push of a change is still on its way, the sidecar holds the data from before it. A decision from that older version is refused, even though it would have asked rather than blocked; once the push lands the call is decided again.
  it("refuses a decision from data older than the last change", async () => {
    let release = () => {};
    let hold = false;
    const w = await world({
      put: async (put) => {
        if (hold) await new Promise<void>((resolve) => (release = resolve));
        await put();
      },
    });
    await w.sync.start();
    expect(await w.verdict()).toBe("ask");
    hold = true;
    w.setMode("read-only");
    const landed = w.sync.changed();
    expect(await w.verdict()).toBe("undecided");
    release();
    await landed;
    expect(await w.verdict()).toBe("deny");
  });

  // TEST_SCENARIO: the sidecar restarts and comes back empty. The first decision finds no data and is refused, and asks for a refill, which fills the sidecar again with the same version, so the next decision goes through.
  it("refills a sidecar that restarted empty", async () => {
    const w = await world();
    await w.sync.start();
    const version = w.sync.required();
    await w.restartOpa();
    expect(await w.verdict()).toBe("undecided");
    await vi.waitFor(() => expect(w.pushed).toEqual([version, version]));
    expect(await w.verdict()).toBe("ask");
  });

  // TEST_SCENARIO: with nothing asking, the periodic push still refills a sidecar that restarted empty.
  it("refills the sidecar on every period", async () => {
    const w = await world({ everyMs: 50 });
    await w.sync.start();
    await w.restartOpa();
    await vi.waitFor(async () => expect(await w.verdict()).toBe("ask"));
  });

  // TEST_SCENARIO: the sidecar is not up yet when the api-server starts. The push fails, decisions are refused meanwhile, and the push is tried again until it lands.
  it("tries a failed push again", async () => {
    let failures = 2;
    const w = await world({
      put: async (put) => {
        if (failures-- > 0) throw new Error("connection refused");
        await put();
      },
    });
    await w.sync.start();
    expect(await w.verdict()).toBe("undecided");
    await vi.waitFor(() => expect(w.pushed).toHaveLength(1));
    expect(await w.verdict()).toBe("ask");
  });

  // TEST_SCENARIO: an api-server that restarts finds its sidecar still holding the versions it pushed. A version starts from the clock, so the new process's first version is larger than every one before, and the old copy is refused until the new one lands.
  it("starts its versions above those of an earlier process", async () => {
    let clock = 1_000;
    const first = createToolPolicySync({
      data: { read: async () => ({}) },
      store: { put: async () => {} },
      log: () => {},
      now: () => clock,
    });
    syncs.push(first);
    await first.start();
    await first.changed();
    await first.changed();
    expect(first.required()).toBe(1_003);
    clock = 1_001;
    const second = createToolPolicySync({
      data: { read: async () => ({}) },
      store: { put: async () => {} },
      log: () => {},
      now: () => clock + 5,
    });
    syncs.push(second);
    await second.start();
    expect(second.required()).toBeGreaterThan(1_003);
  });
});
