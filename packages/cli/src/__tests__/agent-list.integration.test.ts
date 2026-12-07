import { describe, expect, it } from "vitest";
import type { Agent } from "api-server-api";
import {
  type FakeApiServer,
  makeAgent,
  type TempConfig,
  withFakeApiServer,
} from "./fake-api-server.js";
import { runDam, spawnDam } from "./run-dam.js";
import { signInEnv, writeSavedSignIns } from "./saved-sign-ins.js";

function withFixture(
  opts: {
    list: () => Promise<Agent[]>;
    get?: (id: string) => Promise<Agent | null>;
    expectAuthorization?: string;
  },
  body: (fixture: FakeApiServer & TempConfig) => Promise<void>,
) {
  return withFakeApiServer(
    {
      agents: { list: opts.list, get: opts.get ?? (async () => null) },
      expectAuthorization: opts.expectAuthorization,
    },
    body,
  );
}

describe("dam agent list (integration)", () => {
  it("default text output: alphabetical 4-column table, exit 0", async () => {
    await withFixture(
      {
        list: async () => [
          makeAgent({
            id: "agent-0000000000000002",
            name: "staging",
            templateId: "claude-code",
            state: "hibernated",
          }),
          makeAgent({
            id: "agent-0000000000000001",
            name: "prod",
            templateId: "claude-code",
          }),
          makeAgent({
            id: "agent-3",
            name: "test-x",
            templateId: "pi-agent",
            state: "error",
          }),
        ],
        expectAuthorization: "Bearer test-token",
      },
      async ({ env }) => {
        const r = await runDam(["agent", "list"], env);

        expect(r.exitCode, `stderr: ${r.stderr}\nstdout: ${r.stdout}`).toBe(0);
        const lines = r.stdout.trimEnd().split("\n");
        expect(lines[0]).toMatch(/^NAME\s+ID\s+TEMPLATE\s+STATE$/);
        expect(lines[1]).toContain("prod");
        expect(lines[2]).toContain("staging");
        expect(lines[3]).toContain("test-x");
        expect(lines[1]).toContain("agent-0000000000000001");
        expect(lines[3]).toContain("error");
      },
    );
  });

  it("--json output: raw agent[] on stdout, exit 0", async () => {
    const agent = makeAgent({ id: "agent-0000000000000042", name: "prod" });
    await withFixture(
      { list: async () => [agent], expectAuthorization: "Bearer test-token" },
      async ({ env }) => {
        const r = await runDam(["agent", "list", "--json"], env);

        expect(r.exitCode).toBe(0);
        const parsed = JSON.parse(r.stdout) as Array<{
          id: string;
          name: string;
        }>;
        expect(parsed).toHaveLength(1);
        expect(parsed[0]).toMatchObject({
          id: "agent-0000000000000042",
          name: "prod",
        });
      },
    );
  });

  it("empty state: 'No agents.' to stderr, empty stdout, exit 0", async () => {
    await withFixture(
      { list: async () => [], expectAuthorization: "Bearer test-token" },
      async ({ env }) => {
        const r = await runDam(["agent", "list"], env);

        expect(r.exitCode).toBe(0);
        expect(r.stdout).toBe("");
        expect(r.stderr).toContain("No agents.");
      },
    );
  });

  it("bare `dam agent` aliases to `list` (commander isDefault)", async () => {
    await withFixture(
      {
        list: async () => [makeAgent()],
        expectAuthorization: "Bearer test-token",
      },
      async ({ env }) => {
        const r = await runDam(["agent"], env);

        expect(r.exitCode).toBe(0);
        expect(r.stdout).toContain("demo");
        expect(r.stdout).toContain("NAME");
      },
    );
  });

  /** TEST_SCENARIO: AC-5 — the server was saved with a trailing slash, and `--server` names it without one. The saved sign-in is found and used, instead of "not logged in". */
  it("--server without the trailing slash finds the sign-in saved with one", async () => {
    await withFixture(
      {
        list: async () => [makeAgent({ name: "dev-agent" })],
        expectAuthorization: "Bearer saved-access",
      },
      async ({ url, home }) => {
        await writeSavedSignIns(home, [{ host: `${url}/` }]);

        const r = await runDam(
          ["agent", "list", "--server", url, "--json"],
          signInEnv(home),
        );

        expect(r.exitCode, r.stderr).toBe(0);
        expect(JSON.parse(r.stdout)).toEqual([
          expect.objectContaining({ name: "dev-agent" }),
        ]);
      },
    );
  });

  it("missing token (no auth.toml, no DAM_TOKEN): error directs user to dam auth login", async () => {
    await withFixture({ list: async () => [] }, async ({ home }) => {
      const r = await spawnDam(["agent", "list"], {
        HOME: home,
        XDG_STATE_HOME: home,
        PATH: process.env.PATH ?? "",
      });

      expect(r.exitCode).not.toBe(0);
      expect(r.stderr).toContain("dam auth login");
    });
  });
});
