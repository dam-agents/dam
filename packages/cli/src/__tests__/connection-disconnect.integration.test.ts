// TEST_OVERVIEW: `dam connection disconnect` deletes a connection's stored credential, which cannot be undone, so it confirms first. On a terminal it asks, naming the agents the connection is granted to. Without a terminal it refuses unless `--yes` is passed, and never calls the server's delete. Removing a GitHub sign-in removes every connection made from it, so the confirmation names each of them and the agents that lose it; removing one of those connections keeps the sign-in and says how to remove it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const prompts: string[] = [];
let answer = false;
vi.mock("../modules/shared/prompt.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../modules/shared/prompt.js")>()),
  confirm: vi.fn(async (question: string) => {
    prompts.push(question);
    return answer;
  }),
}));

import type { ConnectionView } from "api-server-api";
import { makeAgent, withFakeApiServer } from "./fake-api-server.js";
import { runDam } from "./run-dam.js";

const CONNECTION: ConnectionView = {
  id: "conn-12878a3d36d4",
  ownerId: "fixture-user",
  templateId: "github-pat",
  category: "mcp",
  name: "github-scout",
  status: "active",
  authKind: "header",
  contributions: [],
  hosts: ["api.github.com"],
};

const SIGN_IN: ConnectionView = {
  id: "conn-5191000000aa",
  ownerId: "fixture-user",
  templateId: "github",
  category: "app",
  name: "github",
  status: "active",
  authKind: "oauth",
  contributions: [],
  hosts: ["github.com"],
  isParent: true,
};
const { isParent: _isParent, ...CHILD_BASE } = SIGN_IN;
const FULL: ConnectionView = {
  ...CHILD_BASE,
  id: "conn-5191000000bb",
  parentId: SIGN_IN.id,
  fullAccess: true,
};
const DOCS: ConnectionView = {
  ...CHILD_BASE,
  id: "conn-5191000000cc",
  name: "github-docs",
  parentId: SIGN_IN.id,
};

const AGENTS = [
  makeAgent({
    id: "agent-00000000000000aa",
    name: "scout",
    state: "hibernated",
  }),
  makeAgent({
    id: "agent-00000000000000bb",
    name: "writer",
    state: "hibernated",
  }),
  makeAgent({
    id: "agent-00000000000000cc",
    name: "reviewer",
    state: "hibernated",
  }),
];
const GRANTS: Record<string, string[]> = {
  "agent-00000000000000aa": [CONNECTION.id, FULL.id],
  "agent-00000000000000bb": [DOCS.id],
  "agent-00000000000000cc": ["conn-000000000000", CONNECTION.id, SIGN_IN.id],
};

describe("dam connection disconnect (integration)", () => {
  let deleted: string[];
  const isTTY = process.stdin.isTTY;

  beforeEach(() => {
    deleted = [];
    prompts.length = 0;
    answer = false;
  });

  afterEach(() => {
    process.stdin.isTTY = isTTY;
  });

  function run(args: string[], tty: boolean) {
    process.stdin.isTTY = tty;
    return withFakeApiServer(
      {
        agents: { list: async () => AGENTS },
        ctx: {
          connections: {
            listAndReconcileConnections: async () => [
              CONNECTION,
              SIGN_IN,
              FULL,
              DOCS,
            ],
            getAgentConnections: async (agentId: string) => ({
              agentId,
              connections: (GRANTS[agentId] ?? []).map((connectionId) => ({
                connectionId,
                grantedAt: "2026-10-21T00:00:00Z",
                preferred: false,
              })),
            }),
            deleteConnection: async (id: string) => {
              deleted.push(id);
            },
          },
        },
      },
      ({ env }) => runDam(["connection", "disconnect", ...args], env),
    );
  }

  /** TEST_SCENARIO: An agent's shell has no terminal. Without `--yes` the
   * command exits 2, names the flag and the agents that would lose the
   * connection, and the server's delete is never called. */
  it("refuses without --yes on non-interactive stdin", async () => {
    const r = await run(["github-scout"], false);

    expect(r.exitCode).toBe(2);
    expect(deleted).toEqual([]);
    expect(prompts).toEqual([]);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("pass `--yes`");
    expect(r.stderr).toContain(
      "It is granted to 2 agent(s), which lose it: scout, reviewer.",
    );
  });

  /** TEST_SCENARIO: With `--yes` the connection is deleted without a prompt,
   * on a terminal or not. */
  it("disconnects with --yes without asking", async () => {
    const r = await run(["github-scout", "--yes", "--json"], false);

    expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
    expect(deleted).toEqual([CONNECTION.id]);
    expect(prompts).toEqual([]);
    expect(JSON.parse(r.stdout)).toEqual({
      ok: true,
      id: CONNECTION.id,
      name: "github-scout",
    });
  });

  /** TEST_SCENARIO: On a terminal the command asks, naming the agents the
   * connection is granted to; answering no cancels and deletes nothing. */
  it("asks on a terminal and cancels on no", async () => {
    const r = await run([CONNECTION.id], true);

    expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
    expect(deleted).toEqual([]);
    expect(prompts).toEqual([
      'Disconnect "github-scout" (conn-12878a3d36d4)? This deletes its stored credential and cannot be undone. It is granted to 2 agent(s), which lose it: scout, reviewer.',
    ]);
    expect(r.stdout).toBe("Cancelled.\n");
  });

  /** TEST_SCENARIO: Answering yes on a terminal disconnects. */
  it("disconnects on a terminal after yes", async () => {
    answer = true;
    const r = await run(["github-scout"], true);

    expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
    expect(deleted).toEqual([CONNECTION.id]);
    expect(r.stdout).toBe("✓ Disconnected github-scout (conn-12878a3d36d4).\n");
  });
  /** TEST_SCENARIO: An agent's shell has no terminal. Removing a GitHub
   * sign-in without `--yes` exits 2 and names the agents that hold the
   * sign-in itself, then every connection an earlier release made from it
   * with the agents that lose it, and nothing is deleted. The sign-in is
   * named by its id, since its name means such a connection while one is
   * left. */
  it("names a sign-in's agents, its connections and their agents without --yes", async () => {
    const r = await run([SIGN_IN.id], false);

    expect(r.exitCode).toBe(2);
    expect(deleted).toEqual([]);
    expect(r.stderr).toContain(
      'The GitHub sign-in "github" (conn-5191000000aa). It is granted to 1 agent(s), which lose it: reviewer.\n' +
        "An earlier release made 2 connection(s) from it, which go with it:\n" +
        "  github (conn-5191000000bb): granted to 1 agent(s), which lose it: scout.\n" +
        "  github-docs (conn-5191000000cc): granted to 1 agent(s), which lose it: writer.\n",
    );
  });

  /** TEST_SCENARIO: On a terminal the command asks with that list, and after
   * yes removes the sign-in and reports the connections that went with it. */
  it("asks before it removes a sign-in with its connections", async () => {
    answer = true;
    const r = await run([SIGN_IN.id], true);

    expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
    expect(deleted).toEqual([SIGN_IN.id]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("github-docs (conn-5191000000cc)");
    expect(prompts[0]).toMatch(
      /Disconnect it\? This deletes its stored credential and every connection made from it, and cannot be undone\.$/,
    );
    expect(r.stdout).toBe(
      "✓ Disconnected the GitHub sign-in github (conn-5191000000aa) and the 2 connection(s) made from it: github, github-docs.\n",
    );
  });

  /** TEST_SCENARIO: With `--yes --json` the result lists the connections
   * removed with the sign-in. */
  it("lists the removed connections in --json", async () => {
    const r = await run([SIGN_IN.id, "--yes", "--json"], false);

    expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      ok: true,
      id: SIGN_IN.id,
      name: "github",
      connections: [
        { id: FULL.id, name: "github" },
        { id: DOCS.id, name: "github-docs" },
      ],
    });
  });

  /** TEST_SCENARIO: The name a sign-in shares with its first connection
   * removes the connection only; the sign-in stays, holding its credential,
   * and the command says how to remove it. */
  it("keeps the sign-in when one of its connections goes", async () => {
    const r = await run(["github", "--yes"], false);

    expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
    expect(deleted).toEqual([FULL.id]);
    expect(r.stderr).toContain(
      "note: the GitHub sign-in github (conn-5191000000aa) it was made from stays, with 1 other connection(s); " +
        "remove it with `dam connection disconnect conn-5191000000aa`",
    );
  });
});
