// TEST_OVERVIEW: The commands that ask an agent's owner for something, in place of the platform tools connection_secret and egress_proposal. `dam connection secret-options` lists what may be asked, `request-secret` asks the owner to type a secret on the platform's page and prints only the one-time link, the request's id and its expiry, and `secret-status` prints where the request stands. `dam network propose` proposes a network rule to the owner and `proposal-status` prints its verdict. Each names the agent it runs in, from PLATFORM_AGENT_ID, unless `--agent` names another, and with neither sends nothing; options that ask for nothing are refused before anything is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildRequestSecretCommand,
  buildSecretOptionsCommand,
  buildSecretStatusCommand,
} from "../modules/connection/commands/agent-secret.js";
import {
  buildProposalStatusCommand,
  buildProposeCommand,
} from "../modules/egress/commands/propose.js";
import type { AgentService } from "../modules/agent/index.js";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import { EXIT_INVALID_INPUT } from "../modules/shared/exit-codes.js";
import type { TrpcClient } from "../modules/shared/trpc/trpc-client.js";
import {
  captureCommandOutput,
  commandOutput,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const AGENT = "agent-00000000000000a1";
const TESTER = "agent-00000000000000b2";
const LINK = "https://dam.example.test/connections/secret?request=r-1";

const agents = {
  list: async () => ({
    ok: true,
    value: [
      { id: TESTER, name: "tester", channels: [] },
    ] as unknown as AgentView[],
  }),
} as unknown as AgentService;

function server() {
  const connections = {
    agentSecretOptions: {
      query: vi.fn(async () => ({
        templates: [
          {
            templateId: "openai",
            name: "OpenAI",
            authKind: "header",
            hosts: ["api.openai.com"],
            inputs: [{ name: "org", label: "Organization", required: true }],
          },
        ],
        connections: [
          {
            connectionId: "conn-1",
            name: "GitHub",
            templateId: "github",
            authKind: "header",
          },
        ],
      })),
    },
    requestAgentSecret: {
      mutate: vi.fn(async () => ({
        requestId: "r-1",
        url: LINK,
        expiresAt: "2026-12-11T18:10:00.000Z",
        value: "never-printed",
      })),
    },
    agentSecretRequestStatus: {
      query: vi.fn(async () => ({
        status: "saved",
        connectionId: "conn-2",
        granted: true,
      })),
    },
  };
  const egressRules = {
    propose: {
      mutate: vi.fn(async () => ({
        id: "egressproposal:x",
        status: "pending",
      })),
    },
    proposalStatus: {
      query: vi.fn(async () => ({ id: "egressproposal:x", status: "allowed" })),
    },
  };
  return {
    connections,
    egressRules,
    deps: {
      ...okPreflightDeps(),
      createAgentService: () => agents,
      buildTrpc: () => ({ connections, egressRules }) as unknown as TrpcClient,
    },
  };
}

beforeEach(() => vi.stubEnv("PLATFORM_AGENT_ID", AGENT));
afterEach(() => vi.unstubAllEnvs());

describe("dam connection, asking the owner for a secret", () => {
  // TEST_SCENARIO: secret-options lists, for the agent it runs in, each template with the hosts its secret goes to and its inputs, and the connections whose secret may be replaced.
  it("lists what may be asked", async () => {
    const s = server();
    const out = await runCommand(buildSecretOptionsCommand(s.deps), []);
    expect(s.connections.agentSecretOptions.query).toHaveBeenCalledWith({
      agentId: AGENT,
    });
    expect(out).toContain(
      "openai  OpenAI (header), sends its secret to api.openai.com",
    );
    expect(out).toContain("--input org=…  Organization, required");
    expect(out).toContain("conn-1  GitHub (github)");
  });

  // TEST_SCENARIO: a new connection is asked for with its template, name and inputs, and the command prints the link, the id and the expiry and nothing else the server answers, in text and in JSON.
  it("asks for a new connection and prints only the link, the id and the expiry", async () => {
    const s = server();
    const out = await runCommand(buildRequestSecretCommand(s.deps), [
      "--template",
      "openai",
      "--name",
      "OpenAI",
      "--input",
      "org=acme=1",
    ]);
    expect(s.connections.requestAgentSecret.mutate).toHaveBeenCalledWith({
      agentId: AGENT,
      templateId: "openai",
      name: "OpenAI",
      inputs: { org: "acme=1" },
    });
    expect(out).toContain(LINK);
    expect(out).toContain("dam connection secret-status r-1");
    expect(out).not.toContain("never-printed");
    const json = JSON.parse(
      await runCommand(buildRequestSecretCommand(s.deps), [
        "--connection",
        "conn-1",
        "--json",
      ]),
    ) as Record<string, unknown>;
    expect(json).toEqual({
      requestId: "r-1",
      url: LINK,
      expiresAt: "2026-12-11T18:10:00.000Z",
    });
    expect(s.connections.requestAgentSecret.mutate).toHaveBeenLastCalledWith({
      agentId: AGENT,
      connectionId: "conn-1",
    });
  });

  // TEST_SCENARIO: options that ask for nothing, or for both a new secret and a new connection, or an input that is not <name>=<value>, are refused and nothing is sent.
  it("refuses options that ask for nothing or for both", async () => {
    for (const args of [
      [],
      ["--template", "openai"],
      ["--connection", "conn-1", "--name", "x"],
      ["--template", "openai", "--name", "OpenAI", "--input", "org"],
    ]) {
      const s = server();
      await runCommand(
        buildRequestSecretCommand(s.deps),
        args,
        EXIT_INVALID_INPUT,
      );
      expect(s.connections.requestAgentSecret.mutate).not.toHaveBeenCalled();
    }
  });

  // TEST_SCENARIO: secret-status reads the request for the agent --agent names, by name, and prints the connection it saved, never a secret.
  it("prints where a request stands for the agent --agent names", async () => {
    const s = server();
    const out = await runCommand(buildSecretStatusCommand(s.deps), [
      "r-1",
      "--agent",
      "tester",
    ]);
    expect(s.connections.agentSecretRequestStatus.query).toHaveBeenCalledWith({
      agentId: TESTER,
      requestId: "r-1",
    });
    expect(out).toBe("saved: connection conn-2\n");
  });

  // TEST_SCENARIO: outside an agent's sandbox, with no --agent, the command asks for the agent and sends nothing.
  it("asks for the agent outside a sandbox", async () => {
    vi.stubEnv("PLATFORM_AGENT_ID", "");
    const s = server();
    await runCommand(
      buildRequestSecretCommand(s.deps),
      ["--connection", "conn-1"],
      EXIT_INVALID_INPUT,
    );
    expect(commandOutput.stderr).toContain("--agent <agent>");
    expect(s.connections.requestAgentSecret.mutate).not.toHaveBeenCalled();
  });
});

describe("dam network, proposing a rule to the owner", () => {
  // TEST_SCENARIO: propose sends the host, the reason, the method in upper case, the path and the port for the agent it runs in, and prints the proposal's id and how to read its verdict.
  it("proposes a rule and prints how to read its verdict", async () => {
    const s = server();
    const out = await runCommand(buildProposeCommand(s.deps), [
      "api.example.com",
      "--reason",
      "The nightly report reads its API",
      "--method",
      "get",
      "--path",
      "/v1/*",
      "--port",
      "8443",
    ]);
    expect(s.egressRules.propose.mutate).toHaveBeenCalledWith({
      agentId: AGENT,
      host: "api.example.com",
      reason: "The nightly report reads its API",
      method: "GET",
      path: "/v1/*",
      port: 8443,
    });
    expect(out).toContain("Proposal egressproposal:x: pending");
    expect(out).toContain("dam network proposal-status egressproposal:x");
  });

  // TEST_SCENARIO: a port that is not a whole number is refused before anything is sent.
  it("refuses a port that is not a number", async () => {
    const s = server();
    await runCommand(
      buildProposeCommand(s.deps),
      ["api.example.com", "--reason", "r", "--port", "https"],
      EXIT_INVALID_INPUT,
    );
    expect(s.egressRules.propose.mutate).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: proposal-status reads the verdict for the agent it runs in and prints it.
  it("prints the verdict", async () => {
    const s = server();
    expect(
      await runCommand(buildProposalStatusCommand(s.deps), [
        "egressproposal:x",
      ]),
    ).toBe("Proposal egressproposal:x: allowed\n");
    expect(s.egressRules.proposalStatus.query).toHaveBeenCalledWith({
      agentId: AGENT,
      id: "egressproposal:x",
    });
  });
});
