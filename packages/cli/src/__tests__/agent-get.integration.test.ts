import { describe, expect, it } from "vitest";
import type { Agent } from "api-server-api";
import { makeAgent, withFakeApiServer } from "./fake-api-server.js";
import { runDam, spawnDam } from "./run-dam.js";

function withFixture(
  opts: {
    list?: () => Promise<Agent[]>;
    get?: (id: string) => Promise<Agent | null>;
  },
  body: (env: Record<string, string>) => Promise<void>,
) {
  return withFakeApiServer(
    {
      agents: {
        list: opts.list ?? (async () => []),
        get: opts.get ?? (async () => null),
      },
    },
    ({ env }) => body(env),
  );
}

describe("dam agent get (integration)", () => {
  it("get by id: prints the vertical layout, exit 0", async () => {
    const agent = makeAgent({
      id: "agent-0000000000000042",
      name: "prod",
      templateId: "claude-code",
      spec: {
        name: "prod",
        image: "registry.example.com/claude-code:latest",
        description: "My prod environment",
      },
    });
    await withFixture(
      { get: async (id) => (id === "agent-0000000000000042" ? agent : null) },
      async (env) => {
        const r = await runDam(["agent", "get", "agent-0000000000000042"], env);

        expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
        expect(r.stdout).toMatch(/^NAME:\s+prod$/m);
        expect(r.stdout).toMatch(/^ID:\s+agent-0000000000000042$/m);
        expect(r.stdout).toMatch(/^TEMPLATE:\s+claude-code$/m);
        expect(r.stdout).toMatch(
          /^IMAGE:\s+registry\.example\.com\/claude-code:latest$/m,
        );
        expect(r.stdout).toMatch(/^STATE:\s+running$/m);
        expect(r.stdout).toMatch(/^DESCRIPTION:\s+My prod environment$/m);
      },
    );
  });

  it("get by name: same output, resolver picks the right agent", async () => {
    const agent = makeAgent({ id: "agent-0000000000000077", name: "staging" });
    await withFixture(
      {
        list: async () => [makeAgent({ id: "agent-99", name: "prod" }), agent],
      },
      async (env) => {
        const r = await runDam(["agent", "get", "staging"], env);

        expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
        expect(r.stdout).toMatch(/^NAME:\s+staging$/m);
        expect(r.stdout).toMatch(/^ID:\s+agent-0000000000000077$/m);
      },
    );
  });

  it("get: says why the agent last restarted", async () => {
    const agent = makeAgent({
      id: "agent-0000000000000042",
      podRestartReason: "GuestStoppedAnswering",
      podTerminationReason: "out of memory (OOMKilled)",
      podTerminationCode: "OutOfMemory",
    });
    await withFixture({ get: async () => agent }, async (env) => {
      const r = await runDam(["agent", "get", "agent-0000000000000042"], env);

      expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
      expect(r.stdout).toMatch(
        /^LAST RESTART:\s+out of memory \(OOMKilled\)$/m,
      );
    });
  });

  it("get: words a restart reason that has no termination cause", async () => {
    const agent = makeAgent({
      id: "agent-0000000000000042",
      podRestartReason: "HomeVolumeFull",
    });
    await withFixture({ get: async () => agent }, async (env) => {
      const r = await runDam(["agent", "get", "agent-0000000000000042"], env);

      expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
      expect(r.stdout).toMatch(/^LAST RESTART:\s+its storage was full$/m);
    });
  });

  it("get by id 404: stderr references the id, exit 5", async () => {
    await withFixture({ get: async () => null }, async (env) => {
      const r = await spawnDam(["agent", "get", "agent-00000000deadbeef"], env);

      expect(r.exitCode).toBe(5);
      expect(r.stderr).toContain("no agent with id `agent-00000000deadbeef`");
    });
  });

  it("get by name not-found: stderr references the name, exit 5", async () => {
    await withFixture(
      { list: async () => [makeAgent({ name: "staging" })] },
      async (env) => {
        const r = await runDam(["agent", "get", "prod"], env);

        expect(r.exitCode).toBe(5);
        expect(r.stderr).toContain('no agent named "prod"');
      },
    );
  });

  it("get by name ambiguous: stderr lists matches, exit 5", async () => {
    await withFixture(
      {
        list: async () => [
          makeAgent({ id: "agent-A", name: "prod" }),
          makeAgent({ id: "agent-B", name: "prod" }),
          makeAgent({ id: "agent-C", name: "other" }),
        ],
      },
      async (env) => {
        const r = await runDam(["agent", "get", "prod"], env);

        expect(r.exitCode).toBe(5);
        expect(r.stderr).toContain('multiple agents named "prod"');
        expect(r.stderr).toContain("agent-A");
        expect(r.stderr).toContain("agent-B");
        expect(r.stderr).not.toContain("agent-C");
        expect(r.stderr).toContain("hint: specify by id instead");
      },
    );
  });

  it("--json output: raw agent on stdout", async () => {
    const agent = makeAgent({ id: "agent-0000000000000042", name: "prod" });
    await withFixture({ get: async () => agent }, async (env) => {
      const r = await runDam(
        ["agent", "get", "agent-0000000000000042", "--json"],
        env,
      );

      expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
      const parsed = JSON.parse(r.stdout) as { id: string; name: string };
      expect(parsed).toMatchObject({
        id: "agent-0000000000000042",
        name: "prod",
      });
    });
  });
});
