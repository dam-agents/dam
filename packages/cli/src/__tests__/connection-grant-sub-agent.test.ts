// TEST_OVERVIEW: `dam connection grant` and `dam connection revoke` change only the grants they name, for every caller, and work with an Agent's own key on its sub-agent. Such a key may not list its owner's connections, so a name is read among the connections an Agent holds: the sub-agent's parent for a grant, the sub-agent for a revoke. A refusal of the server is printed in the server's words.
import { TRPCClientError } from "@trpc/client";
import { describe, expect, it, vi } from "vitest";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import { buildGrantCommand } from "../modules/connection/commands/grant.js";
import { buildListCommand } from "../modules/connection/commands/list.js";
import { buildRevokeCommand } from "../modules/connection/commands/revoke.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
} from "../modules/shared/exit-codes.js";
import {
  captureOutput,
  type ConnectionStubs,
  deps,
  ok,
  output,
  run,
  view,
} from "./connection-commands.js";

captureOutput();

const BUILDER = "agent-00000000000000b1";
const TESTER = "agent-00000000000000c2";
const agents = {
  list: async () =>
    ok([
      { id: BUILDER, name: "builder", channels: [] },
      { id: TESTER, name: "tester", channels: [], parentId: BUILDER },
    ] as unknown as AgentView[]),
};

const weather = view({ id: "conn-weather", name: "weather" });
const news = view({ id: "conn-news", name: "news" });
const provider = view({ id: "conn-provider", name: "provider" });

const grantOf = (connection: typeof weather) => ({
  connectionId: connection.id,
  grantedAt: "2026-12-01T09:00:00Z",
  preferred: false,
  connection,
});

function refusal(message: string): Error {
  return TRPCClientError.from({
    error: { code: -32003, message, data: { code: "FORBIDDEN" } },
  } as never);
}

const LIST_REFUSED =
  'An agent acts on itself and its sub-agents, never on the owner\'s account: "credentials:read" is refused.';

/* TEST_OVERVIEW: the server as an Agent's own key meets it: the list of the account's connections is refused, and each Agent's grants are read by its id. */
function asAgentKey(
  held: Record<string, (typeof weather)[]>,
  over: Partial<ConnectionStubs> = {},
): ConnectionStubs {
  return {
    list: async () => {
      throw refusal(LIST_REFUSED);
    },
    agentGrants: async (agentId) => ok((held[agentId] ?? []).map(grantOf)),
    ...over,
  };
}

describe("dam connection grant", () => {
  // TEST_SCENARIO: the owner's key grants one connection to an Agent that already holds another; the call names the one granted and nothing else, and the count printed is the Agent's whole set
  it("sends only the connection it names, and prints the Agent's whole set", async () => {
    const updateAgentConnections = vi.fn(async () => ok(undefined));
    const out = await run(
      buildGrantCommand(
        deps(
          {
            list: async () => ok([weather, news]),
            agentGrants: async () => ok([grantOf(news)]),
            updateAgentConnections,
          },
          agents,
        ),
      ),
      ["builder", "--connection", "weather", "--json"],
    );

    expect(updateAgentConnections).toHaveBeenCalledTimes(1);
    expect(updateAgentConnections).toHaveBeenCalledWith({
      agentId: BUILDER,
      grant: ["conn-weather"],
      revoke: [],
    });
    expect(JSON.parse(out)).toEqual({
      ok: true,
      agentId: BUILDER,
      connectionIds: ["conn-news", "conn-weather"],
    });
  });

  // TEST_SCENARIO: an Agent's own key grants its sub-agent a connection by name; the name is read among the connections the parent holds, since the key may not list the account's
  it("reads a name among the parent's connections when the caller may not list the account's", async () => {
    const updateAgentConnections = vi.fn(async () => ok(undefined));
    const agentGrants = vi.fn(async (agentId: string) =>
      ok(agentId === BUILDER ? [grantOf(provider), grantOf(weather)] : []),
    );
    const out = await run(
      buildGrantCommand(
        deps(asAgentKey({}, { agentGrants, updateAgentConnections }), agents),
      ),
      ["tester", "--connection", "weather"],
    );

    expect(agentGrants).toHaveBeenCalledWith(BUILDER);
    expect(updateAgentConnections).toHaveBeenCalledWith({
      agentId: TESTER,
      grant: ["conn-weather"],
      revoke: [],
    });
    expect(out).toContain(
      "✓ Granted to tester. Agent now has 1 connection(s).",
    );
  });

  // TEST_SCENARIO: an Agent's own key names a connection its owner has but the Agent does not hold; nothing is sent, and the error says where the name was looked for
  it("says a name is not among the connections the parent holds, and sends nothing", async () => {
    const updateAgentConnections = vi.fn(async () => ok(undefined));
    await run(
      buildGrantCommand(
        deps(
          asAgentKey({ [BUILDER]: [provider] }, { updateAgentConnections }),
          agents,
        ),
      ),
      ["tester", "--connection", "weather"],
      EXIT_INVALID_INPUT,
    );

    expect(updateAgentConnections).not.toHaveBeenCalled();
    expect(output.stderr).toContain(
      "error: no connection of that name among the ones the parent of tester holds: weather\n",
    );
    expect(output.stderr).toContain(`dam connection list ${BUILDER}`);
  });

  // TEST_SCENARIO: an Agent's own key names, by id, a connection its parent does not hold; the command cannot tell it from one that does not exist, so the id reaches the server, whose refusal the user reads
  it("sends an id the parent does not hold to the server, and prints its refusal", async () => {
    const sentence =
      'An agent grants only a connection it holds. agent-00000000000000b1 does not hold "news"; only the owner, signed in, grants it.';
    const updateAgentConnections = vi.fn(async () => {
      throw refusal(sentence);
    });
    await run(
      buildGrantCommand(
        deps(
          asAgentKey({ [BUILDER]: [provider] }, { updateAgentConnections }),
          agents,
        ),
      ),
      ["tester", "--connection", "conn-news"],
      EXIT_RUNTIME_FAILURE,
    );

    expect(updateAgentConnections).toHaveBeenCalledWith({
      agentId: TESTER,
      grant: ["conn-news"],
      revoke: [],
    });
    expect(output.stderr).toBe(`error: ${sentence}\n`);
  });

  // TEST_SCENARIO: the owner's key reads every connection of the account, so an id none of them has is unknown there and never sent
  it("refuses an id no connection of the account has, for a caller that lists them", async () => {
    const updateAgentConnections = vi.fn(async () => ok(undefined));
    await run(
      buildGrantCommand(
        deps(
          { list: async () => ok([weather]), updateAgentConnections },
          agents,
        ),
      ),
      ["builder", "--connection", "conn-news"],
      EXIT_INVALID_INPUT,
    );

    expect(updateAgentConnections).not.toHaveBeenCalled();
    expect(output.stderr).toContain(
      "error: unknown connection id or name: conn-news\n",
    );
  });

  // TEST_SCENARIO: the caller may not list the account's connections and the Agent named is no sub-agent, so there is no parent to read; the server's own refusal is printed
  it("prints the server's refusal when the Agent named has no parent to read", async () => {
    const updateAgentConnections = vi.fn(async () => ok(undefined));
    await run(
      buildGrantCommand(
        deps(asAgentKey({}, { updateAgentConnections }), agents),
      ),
      ["builder", "--connection", "weather"],
      EXIT_RUNTIME_FAILURE,
    );

    expect(updateAgentConnections).not.toHaveBeenCalled();
    expect(output.stderr).toBe(`error: ${LIST_REFUSED}\n`);
  });

  // TEST_SCENARIO: the list fails for a reason that is no refusal, such as a server that does not answer; the command must not fall back to an Agent's grants and act on a partial view
  it("does not read an Agent's grants instead when the list fails for another reason", async () => {
    const agentGrants = vi.fn(async () => ok([grantOf(weather)]));
    await run(
      buildGrantCommand(
        deps(
          {
            list: async () => {
              throw new Error("connection reset");
            },
            agentGrants,
          },
          agents,
        ),
      ),
      ["tester", "--connection", "weather"],
      EXIT_RUNTIME_FAILURE,
    );

    expect(agentGrants).not.toHaveBeenCalled();
    expect(output.stderr).toContain("connection reset");
  });

  // TEST_SCENARIO: the server refuses the grant itself, here because the parent no longer holds the connection when the grant is written; the user reads the server's sentence, and the command fails
  it("prints the server's sentence when the server refuses the grant", async () => {
    const sentence =
      'An agent grants only a connection it holds. agent-00000000000000b1 does not hold "weather"; only the owner, signed in, grants it.';
    await run(
      buildGrantCommand(
        deps(
          asAgentKey(
            { [BUILDER]: [weather] },
            {
              updateAgentConnections: async () => {
                throw refusal(sentence);
              },
            },
          ),
          agents,
        ),
      ),
      ["tester", "--connection", "weather"],
      EXIT_RUNTIME_FAILURE,
    );

    expect(output.stderr).toBe(`error: ${sentence}\n`);
    expect(output.stdout).toBe("");
  });
});

describe("dam connection revoke", () => {
  // TEST_SCENARIO: the owner's key revokes one of two connections an Agent holds; the call names the one taken and nothing else
  it("sends only the connection it names, and prints what the Agent keeps", async () => {
    const updateAgentConnections = vi.fn(async () => ok(undefined));
    const out = await run(
      buildRevokeCommand(
        deps(
          {
            list: async () => ok([weather, news]),
            agentGrants: async () => ok([grantOf(weather), grantOf(news)]),
            updateAgentConnections,
          },
          agents,
        ),
      ),
      ["builder", "--connection", "weather", "--json"],
    );

    expect(updateAgentConnections).toHaveBeenCalledTimes(1);
    expect(updateAgentConnections).toHaveBeenCalledWith({
      agentId: BUILDER,
      grant: [],
      revoke: ["conn-weather"],
    });
    expect(JSON.parse(out)).toEqual({
      ok: true,
      agentId: BUILDER,
      connectionIds: ["conn-news"],
    });
  });

  // TEST_SCENARIO: an Agent's own key takes a connection back from its sub-agent by name; the name is read among the connections the sub-agent holds
  it("reads a name among the sub-agent's own connections when the caller may not list the account's", async () => {
    const updateAgentConnections = vi.fn(async () => ok(undefined));
    const out = await run(
      buildRevokeCommand(
        deps(
          asAgentKey(
            { [TESTER]: [provider, weather] },
            { updateAgentConnections },
          ),
          agents,
        ),
      ),
      ["tester", "--connection", "weather"],
    );

    expect(updateAgentConnections).toHaveBeenCalledWith({
      agentId: TESTER,
      grant: [],
      revoke: ["conn-weather"],
    });
    expect(out).toContain(
      "✓ Revoked connection(s) from tester. Agent now has 1.",
    );
  });

  // TEST_SCENARIO: an Agent's own key names a connection its sub-agent does not hold; nothing is sent
  it("says the sub-agent holds no connection of that name, and sends nothing", async () => {
    const updateAgentConnections = vi.fn(async () => ok(undefined));
    await run(
      buildRevokeCommand(
        deps(
          asAgentKey({ [TESTER]: [provider] }, { updateAgentConnections }),
          agents,
        ),
      ),
      ["tester", "--connection", "weather"],
      EXIT_INVALID_INPUT,
    );

    expect(updateAgentConnections).not.toHaveBeenCalled();
    expect(output.stderr).toContain(
      "error: tester holds no connection named: weather\n",
    );
  });

  // TEST_SCENARIO: an Agent's own key names by id a connection the sub-agent's listing does not show; the id reaches the server, which decides
  it("sends an id to the server whoever calls", async () => {
    const updateAgentConnections = vi.fn(async () => ok(undefined));
    await run(
      buildRevokeCommand(
        deps(
          asAgentKey({ [TESTER]: [provider] }, { updateAgentConnections }),
          agents,
        ),
      ),
      ["tester", "--connection", "conn-news"],
    );

    expect(updateAgentConnections).toHaveBeenCalledWith({
      agentId: TESTER,
      grant: [],
      revoke: ["conn-news"],
    });
  });

  // TEST_SCENARIO: the server refuses the revoke, because the Connection is the sub-agent's last model provider; the user reads the server's sentence, and the command fails
  it("prints the server's sentence when the server refuses the revoke", async () => {
    const sentence =
      '"weather" is this agent\'s only model provider. An agent does not remove the last one; the owner does.';
    await run(
      buildRevokeCommand(
        deps(
          asAgentKey(
            { [TESTER]: [weather] },
            {
              updateAgentConnections: async () => {
                throw refusal(sentence);
              },
            },
          ),
          agents,
        ),
      ),
      ["tester", "--connection", "weather"],
      EXIT_RUNTIME_FAILURE,
    );

    expect(output.stderr).toBe(`error: ${sentence}\n`);
    expect(output.stdout).toBe("");
  });
});

describe("dam connection list <agent>", () => {
  // TEST_SCENARIO: an Agent's own key lists what its sub-agent holds; the account's connections are refused, so the rows come from the grants themselves
  it("shows what an Agent holds to a caller that may not list the account's connections", async () => {
    const out = await run(
      buildListCommand(
        deps(asAgentKey({ [TESTER]: [provider, weather] }), agents),
      ),
      ["tester", "--json"],
    );

    expect(
      (JSON.parse(out) as { id: string }[]).map((c) => c.id).sort(),
    ).toEqual(["conn-provider", "conn-weather"]);
  });
});
