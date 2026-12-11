// TEST_OVERVIEW: how a stored parent becomes the `parent` the access decision reads, in the one function that builds an Agent's resource: it counts only when it exists in the Agent's own account and is another Agent; an editor of the parent is an editor of the sub-agent, unless the parent acts as its owner; and what holds an Agent is its parent when one counts, else its account. The Agent a sub-agent's model calls are paid as follows the same rule. Then which model provider a new sub-agent starts with: one its parent holds, never another.
import { accountOfUser } from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  agentResource,
  holderOf,
} from "../../modules/agents/domain/agent-resource.js";
import {
  providerForSubAgent,
  type HeldProvider,
} from "../../modules/agents/domain/sub-agent-provider.js";
import { parentPayerReader } from "../../modules/agents/services/parent-facts.js";
import { memoryParents } from "../helpers/agents-service-stub.js";

const tester = { id: "tester", owner: "ada" };
const builder = {
  id: "builder",
  owner: "ada",
  editors: ["ben@example.test"],
  actsAsOwner: false,
};
const shared = (...editors: string[]) => ({ editors, actsAsOwner: false });

describe("the parent an access decision reads", () => {
  // TEST_SCENARIO: tester's stored parent is builder, in the same account. The decision reads builder as the parent, and builder's editor as an editor of tester beside tester's own.
  it("counts a parent in the same account, with its editors", () => {
    expect(agentResource(tester, shared("cy@example.test"), builder)).toEqual({
      kind: "agent",
      id: "tester",
      account: { kind: "account", id: accountOfUser("ada"), owner: "ada" },
      parent: "builder",
      editors: ["cy@example.test", "ben@example.test"],
      actsAsOwner: false,
      restricted: false,
    });
  });

  // TEST_SCENARIO: builder acts as its owner on the platform, and its Editor List still names Ben, as a write the checks missed could leave it. Ben is no editor of tester through builder: a parent that acts as its owner passes no editors down, and tester's own editor stays one.
  it("takes no editors from a parent that acts as its owner", () => {
    const resource = agentResource(tester, shared("cy@example.test"), {
      ...builder,
      actsAsOwner: true,
    });
    expect(resource?.parent).toBe("builder");
    expect(resource?.editors).toEqual(["cy@example.test"]);
    expect(resource?.actsAsOwner).toBe(false);
  });

  // TEST_SCENARIO: an Agent that acts as its owner carries that on its resource, beside the Editor List as stored, for the access decision to read.
  it("carries whether the Agent acts as its owner", () => {
    expect(
      agentResource(
        tester,
        { editors: ["cy@example.test"], actsAsOwner: true },
        null,
      ),
    ).toMatchObject({ editors: ["cy@example.test"], actsAsOwner: true });
  });

  // TEST_SCENARIO: a row names a parent that must not count: one in another account, one that is gone and so has no owner, or the Agent itself. Each time the decision reads no parent, and none of that parent's editors.
  it.each([
    ["in another account", { ...builder, owner: "kim" }],
    ["that is gone", { ...builder, owner: undefined }],
    ["that is the Agent itself", { ...builder, id: "tester" }],
  ])("ignores a parent %s", (_what, parent) => {
    const resource = agentResource(tester, shared("cy@example.test"), parent);
    expect(resource?.parent).toBeNull();
    expect(resource?.editors).toEqual(["cy@example.test"]);
  });

  // TEST_SCENARIO: an Agent with no parent on record, and an Agent with no owner on record, which is no resource at all.
  it("reads no parent where none is stored, and nothing for an Agent with no owner", () => {
    expect(agentResource(tester, shared(), null)?.parent).toBeNull();
    expect(agentResource({ id: "lost" }, shared(), builder)).toBeNull();
  });
});

describe("what holds an Agent", () => {
  // TEST_SCENARIO: a sub-agent is held by its parent, read with the parent's own editors and no parent of its own.
  it("is its parent when one counts", () => {
    const resource = agentResource(tester, shared("cy@example.test"), builder)!;
    expect(holderOf(resource, builder)).toEqual({
      kind: "agent",
      id: "builder",
      account: resource.account,
      parent: null,
      editors: ["ben@example.test"],
      actsAsOwner: false,
      restricted: false,
    });
    expect(holderOf(resource, { ...builder, actsAsOwner: true })).toMatchObject(
      { id: "builder", actsAsOwner: true },
    );
  });

  // TEST_SCENARIO: an Agent of the account, and a sub-agent whose stored parent does not count, are held by the account, where only the owner has a role.
  it("is its account otherwise", () => {
    const alone = agentResource(tester, shared(), null)!;
    expect(holderOf(alone, null)).toEqual(alone.account);
    const foreign = { ...builder, owner: "kim" };
    const orphan = agentResource(tester, shared(), foreign)!;
    expect(holderOf(orphan, foreign)).toEqual(orphan.account);
  });
});

describe("the model provider a new sub-agent starts with", () => {
  const anthropic: HeldProvider = {
    connectionId: "conn-anthropic",
    type: "anthropic",
    harnesses: ["claude-code"],
  };
  const openai: HeldProvider = {
    connectionId: "conn-openai",
    type: "openai",
    harnesses: ["codex", "pi"],
  };

  // TEST_SCENARIO: the parent holds two providers. A sub-agent on a harness only one of them runs starts with that one.
  it("is one the parent holds that runs the sub-agent's harness", () => {
    expect(providerForSubAgent([anthropic, openai], "codex", undefined)).toBe(
      "conn-openai",
    );
    expect(
      providerForSubAgent([anthropic, openai], "claude-code", undefined),
    ).toBe("conn-anthropic");
  });

  // TEST_SCENARIO: the maker names a model on a provider. The sub-agent starts with that provider when the parent holds it and it runs the harness, and with none when the parent does not hold it.
  it("is the one the named model is on, or none", () => {
    expect(
      providerForSubAgent([anthropic, openai], "pi", "openai/gpt-test"),
    ).toBe("conn-openai");
    expect(
      providerForSubAgent([anthropic], "pi", "openai/gpt-test"),
    ).toBeNull();
    expect(
      providerForSubAgent([anthropic, openai], "pi", "anthropic/claude-test"),
    ).toBeNull();
  });

  // TEST_SCENARIO: a parent with no provider, or none that runs the harness, grants its sub-agent none: nothing is taken from the owner's other providers.
  it("is none when the parent holds none that fits", () => {
    expect(providerForSubAgent([], "claude-code", undefined)).toBeNull();
    expect(providerForSubAgent([openai], "claude-code", undefined)).toBeNull();
  });
});

describe("the Agent a sub-agent's model calls are paid as", () => {
  const owners: Record<string, string> = {
    builder: "ada",
    tester: "ada",
    scratch: "ada",
    "kims-sub": "kim",
  };
  const payerOf = parentPayerReader({
    parents: memoryParents({
      tester: "builder",
      "kims-sub": "builder",
      orphan: "gone",
    }),
    ownerOf: async (id) => owners[id] ?? null,
  });

  // TEST_SCENARIO: tester is a sub-agent of builder in one account, so builder's spend limit bounds what tester spends. An Agent of the account has no such payer.
  it("is its parent in the same account, and nobody for an Agent of the account", async () => {
    expect(await payerOf("tester")).toBe("builder");
    expect(await payerOf("builder")).toBeNull();
    expect(await payerOf("scratch")).toBeNull();
  });

  // TEST_SCENARIO: a record names Ada's builder as the parent of an Agent in Kim's account, and another names a parent that is gone. Neither makes anyone else pay: Kim's Agent never spends Ada's money.
  it("is nobody when the stored parent is in another account or gone", async () => {
    expect(await payerOf("kims-sub")).toBeNull();
    expect(await payerOf("orphan")).toBeNull();
  });
});
