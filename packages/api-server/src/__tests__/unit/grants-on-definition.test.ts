// TEST_OVERVIEW: the grants part of an Agent's definition, which a controller with no database reads, against fakes. Builder is the parent and tester its sub-agent. The scenarios pin that a grant of its own names its derived credential, that a grant held through the parent names only the parent and never a credential, that the writer puts exactly that on the definition and clears the parent when none is left, and that nothing else in the api-server writes credentials or the parent onto a definition.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { grantsOnDefinition } from "../../modules/connections/compose.js";
import {
  grantsDefinitionOf,
  HELD_THROUGH_PARENT_KEY,
  type DefinitionGrants,
} from "../../modules/connections/domain/derived-credentials.js";

const heldKey = (connectionId: string) => ({
  connectionId,
  key: HELD_THROUGH_PARENT_KEY,
});

const BUILDER = "builder";
const TESTER = "tester";

const testerGrants: DefinitionGrants = {
  derived: [
    { connectionId: "conn-platform", key: "agent-tester" },
    { connectionId: "conn-github", key: "github-abc123" },
  ],
  heldThroughParent: {
    parent: BUILDER,
    connectionIds: ["conn-github", "conn-s3"],
  },
};

describe("the grants part of an Agent's definition", () => {
  it("names the derived credential of each grant of its own", () => {
    expect(
      grantsDefinitionOf(["conn-platform", "conn-notion"], {
        derived: [{ connectionId: "conn-platform", key: "agent-builder" }],
        heldThroughParent: null,
      }),
    ).toEqual({
      grantedConnectionIds: ["conn-platform", "conn-notion"],
      derivedCredentials: [
        { connectionId: "conn-platform", key: "agent-builder" },
      ],
      heldThroughParent: null,
    });
  });

  // TEST_SCENARIO: the read answers a key for a Connection tester holds through builder, as a stale or wrong read could. The definition still names only the key no Secret carries for it, so the gateway can only take builder's own, and an older controller sends nothing.
  it("names only the parent for a grant held through it, never a credential it could send", () => {
    expect(
      grantsDefinitionOf(
        ["conn-platform", "conn-github", "conn-s3"],
        testerGrants,
      ),
    ).toEqual({
      grantedConnectionIds: ["conn-platform", "conn-github", "conn-s3"],
      derivedCredentials: [
        { connectionId: "conn-platform", key: "agent-tester" },
        heldKey("conn-github"),
        heldKey("conn-s3"),
      ],
      heldThroughParent: {
        parent: BUILDER,
        connectionIds: ["conn-github", "conn-s3"],
      },
    });
  });

  it("names the parent only for Connections the Agent is granted now", () => {
    expect(
      grantsDefinitionOf(["conn-platform", "conn-s3"], testerGrants)
        .heldThroughParent,
    ).toEqual({ parent: BUILDER, connectionIds: ["conn-s3"] });
    expect(
      grantsDefinitionOf(["conn-platform"], testerGrants).heldThroughParent,
    ).toBeNull();
  });
});

describe("writing an Agent's grants onto its definition", () => {
  function writer(grants: DefinitionGrants) {
    const written: [string, Record<string, unknown>][] = [];
    const write = grantsOnDefinition({
      agentsRepo: {
        patchSpec: async (id, patch) => {
          written.push([id, patch]);
        },
      },
      repo: { definitionGrants: async () => grants },
    });
    return { write, written };
  }

  it("writes the grants, the credentials of its own and the parent, on that Agent alone", async () => {
    const { write, written } = writer(testerGrants);
    await write(TESTER, ["conn-platform", "conn-github"]);
    expect(written).toEqual([
      [
        TESTER,
        {
          grantedConnectionIds: ["conn-platform", "conn-github"],
          derivedCredentials: [
            { connectionId: "conn-platform", key: "agent-tester" },
            heldKey("conn-github"),
          ],
          heldThroughParent: {
            parent: BUILDER,
            connectionIds: ["conn-github"],
          },
        },
      ],
    ]);
  });

  it("clears the parent from a definition that holds nothing through it any more", async () => {
    const { write, written } = writer({ derived: [], heldThroughParent: null });
    await write(TESTER, []);
    expect(written[0]![1]).toMatchObject({ heldThroughParent: null });
  });
});

describe("the api-server's writers of a definition's credentials", () => {
  const SRC = new URL("../../", import.meta.url).pathname;
  const THE_MAPPING = "modules/connections/domain/derived-credentials.ts";
  const THE_STORE = "modules/agent-store/rows.ts";
  const THE_CREATE = "modules/agents/services/agents-service.ts";
  const THE_READ =
    "modules/connections/infrastructure/connections-repository.ts";
  const writes = /\b(?:derivedCredentials|heldThroughParent)\s*[:=]/u;
  const sources = readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .filter((entry) => !entry.parentPath.includes("__tests__"))
    .map((entry) => join(entry.parentPath, entry.name))
    .map((file) => ({
      path: relative(SRC, file),
      text: readFileSync(file, "utf8"),
    }));

  // TEST_SCENARIO: every source file of the api-server, searched for a write of derived credentials or of the parent a grant is held through. Only the one mapping above builds them for a definition, from what the one read answers; the create writes what the mapping gave it, and the store maps them into its rows. So no writer can put a parent's credential on a sub-agent's definition.
  it("builds them only in the one mapping", () => {
    expect(
      sources
        .filter(({ text }) => writes.test(text))
        .map(({ path }) => path)
        .sort(),
    ).toEqual([THE_STORE, THE_CREATE, THE_MAPPING, THE_READ].sort());
  });
});
