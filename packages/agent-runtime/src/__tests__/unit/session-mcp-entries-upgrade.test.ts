// TEST_OVERVIEW: a home from the release before keeps the platform's MCP entry in a document of another name, and a record of the state the runtime applied. This runtime keeps the Sessions' MCP entries in a document only the mcp-entry driver writes, and the driver runs only when the delivered state's hash differs from the applied one. So a runtime that starts on a home without that document forgets the applied state, the same state is applied again, and a Session carries its MCP entries. Once the document is there, also with no entry in it, a start keeps the record.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PLATFORM_MCP_ENTRY_NAME,
  SESSION_REF_HEADER,
  type ApplyStateInput,
  type Contribution,
} from "agent-runtime-api";
import { createFileDocumentStoreBackend } from "../../core/document-store.js";
import { createPlatformMcpEntryStore } from "../../modules/acp/infrastructure/platform-mcp-entry-store.js";
import { createMcpEntryPlugin } from "../../modules/runtime-channel/drivers/mcp-entry-plugin.js";
import { createRuntimeChannelService } from "../../modules/runtime-channel/service.js";
import { createStateStore } from "../../modules/runtime-channel/state-store.js";

const HASH = "hash-of-the-delivered-state";
const platformEntry: Contribution = {
  kind: "mcp-entry",
  name: PLATFORM_MCP_ENTRY_NAME,
  url: "http://hs/mcp",
};

const delivery = (contributions: Contribution[]): ApplyStateInput =>
  ({
    version: 7,
    state: { hash: HASH, contributions },
    events: [],
  }) as ApplyStateInput;

describe("the Sessions' MCP entries after an upgrade", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "session-mcp-upgrade-"));
    mkdirSync(join(home, ".platform"), { recursive: true });
    writeFileSync(
      join(home, ".platform", "platform-mcp-entry.json"),
      JSON.stringify({ url: "http://hs/mcp" }),
    );
    writeFileSync(
      join(home, ".platform", "runtime-state.json"),
      JSON.stringify({
        lastAppliedVersion: 7,
        lastAppliedHash: HASH,
        eventRuns: {},
      }),
    );
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  /* One start of the runtime on the home, wired as the server wires it: the driver's entries go to the Sessions' store, and the applied record is kept only while that store was written. */
  const start = () => {
    const backend = createFileDocumentStoreBackend(home);
    const entries = createPlatformMcpEntryStore(backend);
    const driver = createMcpEntryPlugin({
      onEntries: (written) => entries.set(written),
    }).bind!("mcp-entry", {
      impl: "mcp-entry",
      path: "$HOME/.harness/mcp.json",
    });
    const stateStore = createStateStore(backend, {
      mcpEntriesReady: () => entries.written(),
    });
    let dispatches = 0;
    const service = createRuntimeChannelService({
      dispatcher: {
        apply: async (contributions) => {
          dispatches += 1;
          await driver(contributions, {
            agentHome: home,
            pluginStateDir: join(home, ".state"),
            log: () => {},
          });
          return [];
        },
      },
      eventDispatcher: { invoke: async () => {} },
      stateStore,
      readHarnessConfig: async () => ({}),
      reporter: { report: async () => {} },
      log: () => {},
    });
    return { entries, stateStore, service, dispatches: () => dispatches };
  };

  // TEST_SCENARIO: the Agent's delivered state did not change over the upgrade, so its hash is the one the home's record names. The runtime applies it again all the same, and a Session carries the platform's entry with its reference.
  it("applies the same state again, so a Session carries its MCP entries", async () => {
    const runtime = start();
    const result = await runtime.service.applyState(delivery([platformEntry]));
    expect(result.status).toBe("ok");
    expect(runtime.entries.sessionServers("ref-a", null)).toEqual([
      {
        type: "http",
        name: PLATFORM_MCP_ENTRY_NAME,
        url: "http://hs/mcp",
        headers: [{ name: SESSION_REF_HEADER, value: "ref-a" }],
      },
    ]);
  });

  // TEST_SCENARIO: the runtime starts a second time on the same home. The entries are there now, so the record stands and the same state is not applied again.
  it("keeps the applied record at the next start", async () => {
    await start().service.applyState(delivery([platformEntry]));
    const again = start();
    expect(again.stateStore.read()).toMatchObject({
      lastAppliedVersion: 7,
      lastAppliedHash: HASH,
    });
    await again.service.applyState(delivery([platformEntry]));
    expect(again.dispatches()).toBe(0);
    expect(again.entries.sessionServers("ref-a", null)).toHaveLength(1);
  });

  // TEST_SCENARIO: the Agent has no MCP entry at all. The driver still writes that it wrote none, so the next start keeps the record instead of forgetting it at every start.
  it("keeps the applied record of an Agent with no MCP entry", async () => {
    const first = start();
    await first.service.applyState(delivery([]));
    expect(first.dispatches()).toBe(1);
    const again = start();
    expect(again.stateStore.read()).toMatchObject({
      lastAppliedVersion: 7,
      lastAppliedHash: HASH,
    });
    expect(again.entries.sessionServers("ref-a", null)).toEqual([]);
  });
});
