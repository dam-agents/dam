// TEST_OVERVIEW: the one-time read, after the api-server starts, of the tool lists stored before tool descriptions were kept. A stored list with no description is read again once, through the same path as the Refresh button, and gains the server's descriptions; a list that already has one, a list never read and a list whose last read failed are left alone. A read that fails keeps the old tools and stores the reason, as Refresh does. One Connection is read at a time with a pause between them, a second run in the same process reads nothing, and neither does the next start, as the list now has descriptions. The log gives only how many were refreshed and how many failed.
import { describe, expect, it } from "vitest";
import type { Connection, ConnectionTool } from "api-server-api";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import { createToolDescriptionBackfill } from "../../modules/connections/sagas/tool-description-backfill.js";
import {
  fakeMcpToolLister,
  serviceHarness,
} from "../helpers/connections-service.js";

const templates = createConnectionTemplateRegistry(buildCatalog({}));

const UNDESCRIBED: ConnectionTool[] = [
  { name: "notes_search", readOnly: true },
  { name: "notes_write", readOnly: false },
];

const DESCRIBED: ConnectionTool[] = [
  {
    name: "notes_search",
    readOnly: true,
    description: "Searches the notes by their words.",
  },
  { name: "notes_write", readOnly: false, description: "Writes one note." },
];

const OLD_LISTED_AT = "2026-11-01T00:00:00.000Z";

async function world() {
  const lister = fakeMcpToolLister({ ok: true, tools: UNDESCRIBED });
  const h = serviceHarness({
    templates,
    brandName: "Platform",
    mcpToolLister: lister,
  });
  const connect = async (
    name: string,
    toolAccess: Pick<
      NonNullable<Connection["toolAccess"]>,
      "tools" | "listError"
    >,
  ) => {
    const id = await h.svc.createFromTemplate({
      templateId: "custom-mcp-none",
      authKind: "none",
      name,
      url: `https://${name}.example.com/mcp`,
      headerName: "X-Api-Key",
      value: `${name}-key`,
    });
    const conn = h.rows.get(id)!;
    h.rows.set(id, {
      ...conn,
      toolAccess: {
        ...conn.toolAccess!,
        ...toolAccess,
        listedAt: toolAccess.tools === null ? null : OLD_LISTED_AT,
      },
    });
    return id;
  };
  const ids = {
    older: await connect("older", { tools: UNDESCRIBED, listError: null }),
    described: await connect("described", {
      tools: [DESCRIBED[0]!, UNDESCRIBED[1]!],
      listError: null,
    }),
    neverRead: await connect("never-read", { tools: null, listError: null }),
    failed: await connect("failed", {
      tools: UNDESCRIBED,
      listError: "the server answered HTTP 401",
    }),
  };
  lister.calls.length = 0;
  lister.answer = { ok: true, tools: DESCRIBED };
  const logs: string[] = [];
  const pauses: number[] = [];
  const backfill = () =>
    createToolDescriptionBackfill({
      connections: async () => [...h.rows.values()],
      refresh: (conn) => h.svc.refreshTools({ id: conn.id }),
      log: (message) => logs.push(message),
      pauseMs: 25,
      sleep: async (ms) => {
        pauses.push(ms);
      },
    });
  return { h, lister, ids, logs, pauses, backfill };
}

describe("the tool description backfill at start", () => {
  // TEST_SCENARIO: an upgraded install holds a list read before descriptions were kept, one that has a description, one never read and one whose last read failed. The start reads only the first again, which gains the server's descriptions and a new `listedAt`; the others keep what they stored, and the log gives the counts alone.
  it("refreshes a stored list without descriptions once, and nothing else", async () => {
    const w = await world();
    const before = new Map(w.h.rows);
    expect(await w.backfill().runOnce()).toEqual({ refreshed: 1, failed: 0 });

    expect(w.lister.calls.map((call) => call.url)).toEqual([
      "https://older.example.com/mcp",
    ]);
    expect(w.h.rows.get(w.ids.older)?.toolAccess).toMatchObject({
      tools: DESCRIBED,
      listError: null,
    });
    expect(w.h.rows.get(w.ids.older)?.toolAccess?.listedAt).not.toBe(
      OLD_LISTED_AT,
    );
    for (const id of [w.ids.described, w.ids.neverRead, w.ids.failed])
      expect(w.h.rows.get(id)).toEqual(before.get(id));
    expect(w.logs).toEqual([
      "tool description backfill: 1 connection(s) refreshed, 0 failed",
    ]);
    expect(w.logs.join("\n")).not.toContain("older-key");
  });

  // TEST_SCENARIO: the backfill runs a second time in the same process, and then the api-server starts again. The first answers the earlier result without reading anything; the next start finds the list with descriptions and reads nothing either.
  it("does not refresh again, in the same process or at the next start", async () => {
    const w = await world();
    const backfill = w.backfill();
    const first = await backfill.runOnce();
    expect(await backfill.runOnce()).toBe(first);
    expect(await w.backfill().runOnce()).toEqual({ refreshed: 0, failed: 0 });
    expect(w.lister.calls).toHaveLength(1);
  });

  // TEST_SCENARIO: two lists from before descriptions were kept, and the server of one cannot be read. They are read one after the other with a pause between them; the one that fails keeps its old tools and stores the reason, as Refresh would, and counts as failed.
  it("reads one Connection at a time and keeps a failed one as Refresh would", async () => {
    const w = await world();
    const conn = w.h.rows.get(w.ids.described)!;
    w.h.rows.set(w.ids.described, {
      ...conn,
      toolAccess: { ...conn.toolAccess!, tools: UNDESCRIBED },
    });
    w.lister.list = async (url, headers) => {
      w.lister.calls.push({ url: url.toString(), headers });
      return url.hostname.startsWith("described")
        ? { ok: false, reason: "timed out after 15 s" }
        : { ok: true, tools: DESCRIBED };
    };
    expect(await w.backfill().runOnce()).toEqual({ refreshed: 1, failed: 1 });
    expect(w.pauses).toEqual([25]);
    expect(w.h.rows.get(w.ids.described)?.toolAccess).toMatchObject({
      tools: UNDESCRIBED,
      listedAt: OLD_LISTED_AT,
      listError: "timed out after 15 s",
    });
    expect(w.logs).toEqual([
      "tool description backfill: 1 connection(s) refreshed, 1 failed",
    ]);
  });
});
