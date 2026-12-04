// TEST_OVERVIEW: An agent driving DAM sees and changes from the CLI what the agent's Providers page shows. `dam agent get` shows the granted model providers, the harnesses the runtime carries and the three Session Pair defaults, in its table and under `models` in its JSON. `dam agent update` grants and revokes provider Connections by name or id, saves a default through harnessConfig.rememberSessionPair with only the parts the flags name changed, and with --same-as-chat clears a channel or scheduled default. `dam agent models` lists the models a harness's granted providers offer, read from the api-server's model catalog. `dam agent update --tool-approval` saves the tool approval every session of the agent runs on, or removes it, and `dam agent get` shows it.
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { appRouter } from "api-server-api/router";
import {
  ALL_SCOPES,
  type Agent,
  type ApiContext,
  type ConnectionView,
  type DefaultKind,
  type OwnerModelCatalogView,
  type SessionDefaults,
  type SessionPair,
} from "api-server-api";
import type { HarnessCatalogView, ToolApproval } from "agent-runtime-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runDam } from "./run-dam.js";
import { ownedAgents } from "./owned-agents.js";

const AGENT_ID = "agent-0000000000000001";

function connection(id: string, name: string, templateId: string) {
  return { id, name, templateId } as ConnectionView;
}

const CONNECTIONS = [
  connection("conn-ibm", "IBM proxy", "ibm-litellm"),
  connection("conn-ibm2", "IBM proxy of my own", "ibm-litellm"),
  connection("conn-oai", "My OpenAI", "openai"),
  connection("conn-gh", "github", "github"),
];

const model = (name: string, contextWindow: number, harnesses: string[]) => ({
  name,
  upstreamId: name.slice(name.indexOf("/") + 1),
  contextWindow,
  maxOutputTokens: null,
  reasoning: true,
  vision: true,
  prices: null,
  source: { limits: "table" as const, prices: "none" as const },
  harnesses,
});

const CATALOG: OwnerModelCatalogView = {
  defaultHarness: "claude-code",
  modelRouter: true,
  harnesses: [],
  providers: [
    {
      connectionId: "conn-ibm",
      alias: "ibm",
      template: "ibm-litellm",
      displayName: "IBM ETE LiteLLM Proxy",
      status: "listed",
      listedAt: new Date(0).toISOString(),
      harnesses: ["claude-code", "codex"],
      models: [
        model("ibm/aws/claude-opus-4-8", 1000000, ["claude-code"]),
        model("ibm/gpt-5.5", 400000, ["claude-code", "codex"]),
        model(
          "ibm/rits/nvidia/NVIDIA-Nemotron-3-Ultra-550B-A55B-NVFP4",
          262144,
          ["claude-code", "codex"],
        ),
      ],
    },
    {
      connectionId: "conn-oai",
      alias: "openai",
      template: "openai",
      displayName: "OpenAI",
      status: "unavailable",
      listedAt: null,
      harnesses: ["claude-code", "codex"],
      models: [],
    },
  ],
};

const SECOND_IBM: OwnerModelCatalogView["providers"][number] = {
  ...CATALOG.providers[0]!,
  connectionId: "conn-ibm2",
};

describe("dam agent get / update / models (integration)", () => {
  let home: string;
  let server: Server;
  let host: string;
  let granted: string[];
  let defaults: SessionDefaults;
  let remembered: { kind: DefaultKind; pair: SessionPair }[];
  let cleared: DefaultKind[];
  let toolApprovals: (ToolApproval | null)[];
  let grantCalls: { grant: string[]; revoke: string[] }[];
  let catalogAgent: string | undefined;
  let rememberRefusal: string | null;
  let connectionsRefusal: string | null;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "dam-agent-models-"));
    granted = ["conn-ibm", "conn-gh"];
    defaults = {
      chat: {
        harness: "claude-code",
        provider: "conn-ibm",
        model: "ibm/aws/claude-opus-4-8",
        settings: { effort: "high" },
      },
      channel: null,
      scheduled: {
        harness: "codex",
        provider: "conn-ibm",
        model: "ibm/gpt-5.5",
      },
    };
    remembered = [];
    cleared = [];
    toolApprovals = [];
    grantCalls = [];
    catalogAgent = undefined;
    rememberRefusal = null;
    connectionsRefusal = null;

    const apiContext = {
      user: { sub: "fixture-user", scopes: ALL_SCOPES, agentIds: "*" },
      actOnAgent: async () => ({ ok: true, ctx: apiContext }),
      acrossAgents: async () => apiContext,
      terms: { isAccepted: async () => true },
      invocationsQuery: { listTargets: async () => [] },
      agents: ownedAgents({
        get: async (): Promise<Agent> => ({
          id: AGENT_ID,
          name: "demo",
          templateId: "default",
          spec: { name: "demo", image: "" },
          state: "running",
          effectiveHibernationTimeoutMin: 60,
          features: { liveUpdates: true },
          stopRequested: false,
          disabled: false,
          overBudget: false,
          podRestarts: 0,
          contributionFailures: [],
          unsupportedContributionKinds: [],
          workspaceFailures: [],
          channels: [],
        }),
      }),
      connections: {
        listAndReconcileConnections: async () => {
          if (connectionsRefusal !== null) {
            const { TRPCError } = await import("@trpc/server");
            throw new TRPCError({
              code: "FORBIDDEN",
              message: connectionsRefusal,
            });
          }
          return CONNECTIONS;
        },
        modelCatalog: async (agentId?: string) => {
          catalogAgent = agentId;
          return granted.includes("conn-ibm2")
            ? { ...CATALOG, providers: [...CATALOG.providers, SECOND_IBM] }
            : CATALOG;
        },
        getAgentConnections: async (agentId: string) => ({
          agentId,
          connections: granted.map((connectionId) => ({
            connectionId,
            grantedAt: new Date(0).toISOString(),
            preferred: false,
          })),
        }),
        updateAgentConnections: async (
          _agentId: string,
          change: { grant: string[]; revoke: string[] },
        ) => {
          grantCalls.push(change);
          granted = [
            ...granted.filter((id) => !change.revoke.includes(id)),
            ...change.grant.filter((id) => !granted.includes(id)),
          ];
        },
      },
      harnessConfig: {
        status: async () => ({
          supported: true,
          catalog: null,
          sessionModel: true,
          modelRouter: true,
          followsDefaults: true,
          defaultHarness: "claude-code",
          harnesses: [
            { name: "claude-code", harnessConfig: true, sessionModel: true },
            { name: "codex", harnessConfig: true, sessionModel: true },
          ],
        }),
        sessionDefaults: async () => ({ ...defaults, chatProfileId: null }),
        rememberSessionPair: async (
          _agentId: string,
          kind: DefaultKind,
          pair: SessionPair,
        ) => {
          if (rememberRefusal !== null) {
            const { TRPCError } = await import("@trpc/server");
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: rememberRefusal,
            });
          }
          remembered.push({ kind, pair });
          defaults = { ...defaults, [kind]: pair };
        },
        clearSessionDefault: async (
          _agentId: string,
          kind: Exclude<DefaultKind, "chat">,
        ) => {
          cleared.push(kind);
          defaults = { ...defaults, [kind]: null };
        },
        setToolApproval: async (
          _agentId: string,
          toolApproval: ToolApproval | null,
        ) => {
          toolApprovals.push(toolApproval);
          defaults = { ...defaults, toolApproval };
        },
      },
    } as unknown as ApiContext;

    server = createServer(async (req, res) => {
      if (req.url === "/api/version") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ serverVersion: "0.0.1", minClientVersion: "0.0.0" }),
        );
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = Buffer.concat(chunks);
      const request = new Request(`http://localhost${req.url}`, {
        method: req.method!,
        headers: { "content-type": "application/json" },
        body: body.length > 0 ? body : undefined,
      });
      const response = await fetchRequestHandler({
        endpoint: "/api/trpc",
        req: request,
        router: appRouter,
        createContext: () => apiContext,
      });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    host = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((done) => server.close(() => done()));
    await rm(home, { recursive: true, force: true });
  });

  function dam(...args: string[]) {
    return runDam([...args, "--server", host], {
      HOME: home,
      XDG_CONFIG_HOME: home,
      XDG_STATE_HOME: home,
      DAM_TOKEN: "test-token",
    });
  }

  /**
   * TEST_SCENARIO: an agent told that a run needs a default model must be
   * able to check whether one is set, which providers it may use and which
   * harnesses it has, without a screenshot of the Providers page.
   */
  it("agent get shows the providers, harnesses and defaults", async () => {
    const r = await dam("agent", "get", AGENT_ID);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^PROVIDERS:\s+IBM proxy \(ibm\)$/m);
    expect(r.stdout).toMatch(/^HARNESSES:\s+claude-code \(default\), codex$/m);
    expect(r.stdout).toMatch(
      /^DEFAULT:\s+ibm\/aws\/claude-opus-4-8 on claude-code \(effort=high\)$/m,
    );
    expect(r.stdout).toMatch(/^CHANNEL DEFAULT:\s+same as chat$/m);
    expect(r.stdout).toMatch(/^SCHEDULED DEFAULT:\s+ibm\/gpt-5\.5 on codex$/m);
  });

  /**
   * TEST_SCENARIO: a script parses `--json`, so the same facts are there,
   * beside the agent's own fields, with a default that is not set as null.
   */
  it("agent get --json carries the models object", async () => {
    defaults = { chat: null, channel: null, scheduled: null };
    const r = await dam("agent", "get", AGENT_ID, "--json");
    expect(r.exitCode, r.stderr).toBe(0);
    const parsed = JSON.parse(r.stdout) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      id: AGENT_ID,
      models: {
        providers: [{ id: "conn-ibm", name: "IBM proxy", alias: "ibm" }],
        harnesses: ["claude-code", "codex"],
        defaultHarness: "claude-code",
        defaults: { chat: null, channel: null, scheduled: null },
      },
    });
  });

  /**
   * TEST_SCENARIO: new runs start on the saved chat default's harness, so
   * the (default) mark and `defaultHarness` follow it, not the harness the
   * runtime reports as its own default.
   */
  it("agent get marks the saved chat harness as the default", async () => {
    defaults = {
      chat: { harness: "codex", provider: null, model: "ibm/gpt-5.5" },
      channel: null,
      scheduled: null,
    };
    const r = await dam("agent", "get", AGENT_ID);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^HARNESSES:\s+claude-code, codex \(default\)$/m);
    const json = await dam("agent", "get", AGENT_ID, "--json");
    expect(json.exitCode, json.stderr).toBe(0);
    const parsed = JSON.parse(json.stdout) as {
      models: { defaultHarness: string; defaults: SessionDefaults };
    };
    expect(parsed.models.defaultHarness).toBe("codex");
    expect(parsed.models.defaults.chat?.harness).toBe("codex");
  });

  /**
   * TEST_SCENARIO: a default whose model's provider is no longer granted
   * fails every run, so the table says so instead of looking set.
   */
  it("agent get warns about a default on a provider the agent lost", async () => {
    granted = ["conn-oai"];
    const r = await dam("agent", "get", AGENT_ID);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toMatch(
      /^DEFAULT:.*no ibm provider is granted, so runs fail$/m,
    );
  });

  /**
   * TEST_SCENARIO: an API key without credentials:read cannot list the
   * Connections; get still shows the agent and its defaults, and says why
   * the providers are missing instead of showing none.
   */
  it("agent get says which part it could not read", async () => {
    connectionsRefusal = "Requires one of: credentials:read";
    const r = await dam("agent", "get", AGENT_ID);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toMatch(
      /^PROVIDERS:\s+<could not read: Requires one of: credentials:read>$/m,
    );
    expect(r.stdout).toMatch(/^DEFAULT:\s+ibm\/aws\/claude-opus-4-8 on/m);
  });

  /**
   * TEST_SCENARIO: changing only the model keeps the default's harness and
   * its settings, as the Providers page does when a model is picked.
   */
  it("agent update --model keeps the harness and settings", async () => {
    const r = await dam("agent", "update", AGENT_ID, "--model", "ibm/gpt-5.5");
    expect(r.exitCode, r.stderr).toBe(0);
    expect(remembered).toEqual([
      {
        kind: "chat",
        pair: {
          harness: "claude-code",
          provider: null,
          model: "ibm/gpt-5.5",
          settings: { effort: "high" },
        },
      },
    ]);
    expect(r.stdout).toMatch(/^DEFAULT:\s+ibm\/gpt-5\.5 on claude-code/m);
  });

  /**
   * TEST_SCENARIO: settings belong to one harness, so a new harness starts
   * the default without them unless --setting gives new ones.
   */
  it("agent update --harness drops the old harness's settings", async () => {
    const r = await dam(
      "agent",
      "update",
      AGENT_ID,
      "--harness",
      "codex",
      "--model",
      "ibm/gpt-5.5",
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(remembered[0]?.pair).toEqual({
      harness: "codex",
      provider: null,
      model: "ibm/gpt-5.5",
    });
    expect(r.stdout).toMatch(/^HARNESSES:\s+claude-code, codex \(default\)$/m);
  });

  /**
   * TEST_SCENARIO: a channel or scheduled default starts from what that
   * kind runs on now: its own default when it has one, else the chat one.
   */
  it("agent update --kind channel starts from the chat default it follows", async () => {
    const r = await dam(
      "agent",
      "update",
      AGENT_ID,
      "--kind",
      "channel",
      "--setting",
      "effort=low",
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(remembered).toEqual([
      {
        kind: "channel",
        pair: {
          harness: "claude-code",
          provider: null,
          model: "ibm/aws/claude-opus-4-8",
          settings: { effort: "low" },
        },
      },
    ]);
  });

  /**
   * TEST_SCENARIO: --same-as-chat is the CLI's "Same as chat" switch: it
   * clears the kind's own default instead of saving a copy of chat's.
   */
  it("agent update --same-as-chat clears the kind's own default", async () => {
    const r = await dam(
      "agent",
      "update",
      AGENT_ID,
      "--kind",
      "scheduled",
      "--same-as-chat",
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(cleared).toEqual(["scheduled"]);
    expect(remembered).toEqual([]);
    expect(r.stdout).toMatch(/^SCHEDULED DEFAULT:\s+same as chat$/m);
  });

  /**
   * TEST_SCENARIO: providers are granted and revoked by name or id in one
   * call, and an unknown one stops the command before anything changes.
   */
  it("agent update grants and revokes providers by name or id", async () => {
    const r = await dam(
      "agent",
      "update",
      AGENT_ID,
      "--provider",
      "My OpenAI",
      "--remove-provider",
      "conn-ibm",
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(grantCalls).toEqual([{ grant: ["conn-oai"], revoke: ["conn-ibm"] }]);
    expect(r.stdout).toMatch(/^PROVIDERS:\s+My OpenAI \(openai\)$/m);

    const unknown = await dam(
      "agent",
      "update",
      AGENT_ID,
      "--provider",
      "nope",
    );
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr).toContain("unknown connection id or name: nope");

    const notProvider = await dam(
      "agent",
      "update",
      AGENT_ID,
      "--provider",
      "github",
    );
    expect(notProvider.exitCode).toBe(2);
    expect(notProvider.stderr).toContain(
      "github is not a model-provider connection",
    );
    expect(grantCalls).toHaveLength(1);
  });

  /**
   * TEST_SCENARIO: swapping one provider for another of the same alias in one
   * update must not leave a default on the Connection just taken away: every
   * default kind that named it moves to the new one, and the output says so.
   */
  it("agent update moves the defaults off a removed provider to its replacement", async () => {
    defaults = {
      ...defaults,
      channel: {
        harness: "claude-code",
        provider: "conn-ibm",
        model: "ibm/gpt-5.5",
      },
    };
    const r = await dam(
      "agent",
      "update",
      AGENT_ID,
      "--provider",
      "conn-ibm2",
      "--remove-provider",
      "conn-ibm",
      "--json",
    );
    expect(r.exitCode, r.stderr).toBe(0);
    const parsed = JSON.parse(r.stdout) as {
      defaults: SessionDefaults;
      defaultMoves: unknown[];
    };
    expect(parsed.defaults.chat).toEqual({
      harness: "claude-code",
      provider: "conn-ibm2",
      model: "ibm/aws/claude-opus-4-8",
      settings: { effort: "high" },
    });
    expect(parsed.defaults.channel?.provider).toBe("conn-ibm2");
    expect(parsed.defaults.scheduled?.provider).toBe("conn-ibm2");
    expect(parsed.defaultMoves).toEqual([
      {
        kind: "chat",
        model: "ibm/aws/claude-opus-4-8",
        from: "conn-ibm",
        to: "conn-ibm2",
      },
      {
        kind: "channel",
        model: "ibm/gpt-5.5",
        from: "conn-ibm",
        to: "conn-ibm2",
      },
      {
        kind: "scheduled",
        model: "ibm/gpt-5.5",
        from: "conn-ibm",
        to: "conn-ibm2",
      },
    ]);
    expect(r.stderr).toContain(
      "note: the chat default (ibm/aws/claude-opus-4-8) moved from IBM proxy to IBM proxy of my own",
    );
    expect(r.stderr).toContain(
      "note: the scheduled default (ibm/gpt-5.5) moved",
    );
  });

  /**
   * TEST_SCENARIO: with no provider of the same alias left, a default cannot
   * move; the output names each one left without a provider and how to set a
   * new one, instead of succeeding in silence.
   */
  it("agent update warns about a default with no provider left", async () => {
    const r = await dam(
      "agent",
      "update",
      AGENT_ID,
      "--provider",
      "My OpenAI",
      "--remove-provider",
      "conn-ibm",
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(remembered).toEqual([]);
    expect(r.stderr).toContain(
      "warning: the chat default (ibm/aws/claude-opus-4-8) ran on IBM proxy, which the agent no longer holds, and it has no provider now",
    );
    expect(r.stderr).toContain(
      "hint: set one with `dam agent update demo --model <provider>/<model id>`",
    );
    expect(r.stderr).toContain(
      "warning: the scheduled default (ibm/gpt-5.5) ran on IBM proxy",
    );
    expect(r.stderr).toContain(
      "hint: set one with `dam agent update demo --kind scheduled --model",
    );
    expect(r.stderr).not.toContain("channel default");
  });

  /**
   * TEST_SCENARIO: the server keeps the rules about which pair is valid, so
   * a move it refuses leaves the default without a provider, and the
   * warning carries the server's reason.
   */
  it("agent update warns with the server's reason when a move is refused", async () => {
    rememberRefusal = "the codex harness cannot run on that provider";
    const r = await dam(
      "agent",
      "update",
      AGENT_ID,
      "--provider",
      "conn-ibm2",
      "--remove-provider",
      "conn-ibm",
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(
      "warning: the scheduled default (ibm/gpt-5.5) ran on IBM proxy, which the agent no longer holds, and it has no provider now: the codex harness cannot run on that provider",
    );
  });

  /**
   * TEST_SCENARIO: a default the same update sets with --model is the
   * caller's pick, so it is saved as asked and never moved after it.
   */
  it("agent update leaves a default the same update sets", async () => {
    const r = await dam(
      "agent",
      "update",
      AGENT_ID,
      "--provider",
      "conn-ibm2",
      "--remove-provider",
      "conn-ibm",
      "--model",
      "ibm/gpt-5.5",
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(remembered.map((m) => m.kind)).toEqual(["chat", "scheduled"]);
    expect(remembered[0]?.pair.provider).toBeNull();
    expect(r.stderr).not.toContain("the chat default");
  });

  /**
   * TEST_SCENARIO: the server owns which pair is valid; its refusal reaches
   * the user word for word.
   */
  it("agent update prints the server's refusal", async () => {
    rememberRefusal = "this agent holds no anthropic provider";
    const r = await dam(
      "agent",
      "update",
      AGENT_ID,
      "--model",
      "anthropic/claude-opus-4-8",
    );
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("this agent holds no anthropic provider");
  });

  /**
   * TEST_SCENARIO: an owner who wants every session of the agent to run its
   * tools unasked sets it once on the agent, and the answer shows what the
   * agent now holds.
   */
  it("agent update --tool-approval saves the agent's tool approval", async () => {
    const r = await dam(
      "agent",
      "update",
      AGENT_ID,
      "--tool-approval",
      "bypass",
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(toolApprovals).toEqual(["bypass"]);
    expect(remembered).toEqual([]);
    expect(r.stdout).toMatch(/^TOOL APPROVAL:\s+bypass$/m);
  });

  /**
   * TEST_SCENARIO: `default` takes the agent's tool approval away, so each
   * harness starts its sessions on its own approval again.
   */
  it("agent update --tool-approval default removes it", async () => {
    defaults = { ...defaults, toolApproval: "bypass" };
    const r = await dam(
      "agent",
      "update",
      AGENT_ID,
      "--tool-approval",
      "default",
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expect(toolApprovals).toEqual([null]);
    expect(r.stdout).toMatch(/^TOOL APPROVAL:\s+not set/m);
  });

  /**
   * TEST_SCENARIO: a value that is no tool approval, such as a harness's own
   * mode name, is refused before any call, with the values the flag takes.
   */
  it("agent update --tool-approval refuses a value it does not know", async () => {
    const r = await dam(
      "agent",
      "update",
      AGENT_ID,
      "--tool-approval",
      "bypassPermissions",
    );
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain("ask");
    expect(r.stderr).toContain("bypass");
    expect(toolApprovals).toEqual([]);
  });

  /** TEST_SCENARIO: an agent with a tool approval shows it beside its defaults, so nobody has to open the web app to learn why its sessions do not ask. */
  it("agent get shows the agent's tool approval", async () => {
    defaults = { ...defaults, toolApproval: "auto" };
    const r = await dam("agent", "get", AGENT_ID);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^TOOL APPROVAL:\s+auto$/m);
  });

  it("agent update with no change to make is invalid input", async () => {
    const r = await dam("agent", "update", AGENT_ID);
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain("nothing to change");
  });

  /**
   * TEST_SCENARIO: the model names to pass to --model come from the agent's
   * granted providers in the api-server's catalog, for its default harness
   * unless --harness names another, and a provider that has not listed yet is
   * named, not silently missing. An internal model, which only the platform's
   * own calls use, is not listed.
   */
  it("agent models lists the catalog's models as --model takes them", async () => {
    const r = await dam("agent", "models", AGENT_ID);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(catalogAgent).toBe(AGENT_ID);
    expect(r.stdout).toMatch(/^MODEL\s+PROVIDER\s+CONTEXT$/m);
    expect(r.stdout).toMatch(
      /^ibm\/aws\/claude-opus-4-8\s+IBM ETE LiteLLM Proxy\s+1000000$/m,
    );
    expect(r.stdout).toMatch(
      /^ibm\/gpt-5\.5\s+IBM ETE LiteLLM Proxy\s+400000$/m,
    );
    expect(r.stdout).toContain(
      "note: OpenAI has not listed its models yet; try again in a minute",
    );
    expect(r.stdout).not.toContain("Nemotron");

    const json = await dam(
      "agent",
      "models",
      AGENT_ID,
      "--harness",
      "codex",
      "--json",
    );
    expect(json.exitCode, json.stderr).toBe(0);
    const codex = JSON.parse(json.stdout) as HarnessCatalogView;
    expect(codex.harness).toBe("codex");
    expect(codex.providers.flatMap((p) => p.models.map((m) => m.name))).toEqual(
      ["ibm/gpt-5.5"],
    );
  });

  /**
   * TEST_SCENARIO: with no --harness, the catalog is the one for the harness
   * new runs start on, the saved chat default's, so a model picked from it
   * is one that harness takes.
   */
  it("agent models lists the saved chat harness's catalog", async () => {
    defaults = {
      chat: { harness: "codex", provider: null, model: "ibm/gpt-5.5" },
      channel: null,
      scheduled: null,
    };
    const r = await dam("agent", "models", AGENT_ID, "--json");
    expect(r.exitCode, r.stderr).toBe(0);
    const catalog = JSON.parse(r.stdout) as HarnessCatalogView;
    expect(catalog.harness).toBe("codex");
  });
});
