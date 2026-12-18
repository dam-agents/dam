// TEST_OVERVIEW: which Connections a Restricted Agent may hold and which hosts each opens there: a Connection the operators' list allows opens only the hosts its entry names, a Connection the list does not name is refused, and a custom MCP server is held only inside the organization and opens no host. On a Restricted Agent a tool that is not a read tool asks where its rule would allow it.
import type { Connection } from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  restrictedConnectionOpens,
  restrictedConnectionVerdict,
} from "../../modules/connections/domain/restricted-connections.js";
import { writesAsk } from "../../modules/connections/domain/tool-access.js";

const connection = (
  templateId: string,
  contributions: Connection["contributions"],
) => ({ templateId, contributions });

const allow = (host: string) => ({ kind: "egress-allow" as const, host });

const ENTRIES = [{ template: "custom-header", hosts: ["api.weather.test"] }];
const INSIDE = ["wiki.corp.example"];

describe("a Restricted Agent's Connections", () => {
  // TEST_SCENARIO: a Connection of a listed Template is held when it names a listed host, and opens that host only; one that names no listed host, or whose Template is not listed, is refused as not allowed.
  it("holds a listed Connection and opens only its listed hosts", () => {
    const weather = restrictedConnectionVerdict(
      connection("custom-header", [
        allow("api.weather.test"),
        allow("cdn.weather.test"),
      ]),
      ENTRIES,
      INSIDE,
    );
    expect(restrictedConnectionOpens(weather, "api.weather.test")).toBe(true);
    expect(restrictedConnectionOpens(weather, "cdn.weather.test")).toBe(false);
    expect(
      restrictedConnectionVerdict(
        connection("custom-header", [allow("api.news.test")]),
        ENTRIES,
        INSIDE,
      ),
    ).toEqual({ allowed: false, reason: "not-allowed" });
    expect(
      restrictedConnectionVerdict(
        connection("github", [allow("api.weather.test")]),
        ENTRIES,
        INSIDE,
      ),
    ).toEqual({ allowed: false, reason: "not-allowed" });
  });

  // TEST_SCENARIO: a custom MCP server inside the organization is held and opens no host of its own; one whose server is outside is refused, whatever the operators' list says.
  it("holds a custom MCP server only inside the organization", () => {
    const mcp = (host: string) =>
      connection("custom-mcp-none", [
        allow(host),
        { kind: "mcp-entry", name: "notes", url: `https://${host}/mcp` },
      ]);
    const inside = restrictedConnectionVerdict(
      mcp("wiki.corp.example"),
      ENTRIES,
      INSIDE,
    );
    expect(inside).toEqual({ allowed: true, opens: [] });
    expect(restrictedConnectionOpens(inside, "wiki.corp.example")).toBe(false);
    expect(
      restrictedConnectionVerdict(mcp("httpbin.org"), ENTRIES, INSIDE),
    ).toEqual({ allowed: false, reason: "mcp-outside" });
  });

  // TEST_SCENARIO: every tool that is not a read tool asks where its rule allows it, an override included; a read tool and a block keep their rule.
  it("makes every write ask", () => {
    expect(
      writesAsk(
        {
          read: "allow",
          write: "allow",
          overrides: { search: "allow", delete: "allow", drop: "block" },
        },
        ["search"],
      ),
    ).toEqual({
      read: "allow",
      write: "ask",
      overrides: { search: "allow", delete: "ask", drop: "block" },
    });
  });
});
