// TEST_OVERVIEW: An Agent publishes a skill it made with `dam skill publish`, using the key the platform issues it, as it once did with a platform tool. The fake server decides every call as the platform's one access decision does for that key, so the command works on the Agent itself and is refused on any other Agent of the account.
import {
  accountOfUser,
  authorize,
  PLATFORM_AGENT_KEY_SCOPES,
  type AccountResource,
  type Agent,
  type Authenticated,
  type Permission,
  type SkillPublishInput,
  type SkillSource,
  type Target,
} from "api-server-api";
import { describe, expect, it } from "vitest";
import { makeAgent, withFakeApiServer } from "./fake-api-server.js";
import { runDam } from "./run-dam.js";

const ACCOUNT: AccountResource = {
  kind: "account",
  id: accountOfUser("fixture-user"),
  owner: "fixture-user",
};

const writer = makeAgent({ id: "agent-00000000000000a1", name: "writer" });
const sibling = makeAgent({ id: "agent-00000000000000a2", name: "sibling" });

const SOURCE: SkillSource = {
  id: "skl-src-acme",
  name: "acme/skills",
  gitUrl: "https://github.com/acme/skills",
  canPublish: true,
};

const writersKey: Authenticated = {
  principal: { kind: "agent", id: writer.id, account: ACCOUNT },
  credential: {
    kind: "agentKey",
    id: "writer-key",
    scopes: PLATFORM_AGENT_KEY_SCOPES,
  },
};

function refusedForWritersKey(permission: Permission, on: Target): boolean {
  if (on.on !== "agent" || on.agent.kind !== "agent") return true;
  return !authorize(writersKey, permission, {
    kind: "agent",
    id: on.agent.agentId,
    account: ACCOUNT,
    parent: null,
    editors: [],
    actsAsOwner: false,
    restricted: false,
  }).allowed;
}

async function publishAs(args: string[]) {
  const published: SkillPublishInput[] = [];
  const agents: Agent[] = [writer, sibling];
  const result = await withFakeApiServer(
    {
      agents: {
        list: async () => agents,
        get: async (id: string) => agents.find((a) => a.id === id) ?? null,
      },
      refuses: refusedForWritersKey,
      ctx: {
        skills: {
          listSources: async () => [SOURCE],
          publish: async (input: SkillPublishInput) => {
            published.push(input);
            return {
              prUrl: "https://github.com/acme/skills/pull/7",
              branch: "add-brief",
            };
          },
        },
      },
      onError: () => {},
    },
    ({ env }) => runDam(["skill", "publish", ...args], env),
  );
  return { result, published };
}

describe("dam skill publish with an Agent's own key", () => {
  // TEST_SCENARIO: the Agent names itself by its id, as `"$PLATFORM_AGENT_ID"` does inside it, and the source by its URL; the one publish call names the Agent, the resolved source and the skill, with the title and body given, and the pull request's address is printed.
  it("publishes a skill the Agent made on itself", async () => {
    const { result, published } = await publishAs([
      writer.id,
      "--name",
      "brief",
      "--source",
      SOURCE.gitUrl,
      "--title",
      "Add brief",
      "--body",
      "Writes the brief.",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(published).toEqual([
      {
        agentId: writer.id,
        sourceId: SOURCE.id,
        name: "brief",
        title: "Add brief",
        body: "Writes the brief.",
      },
    ]);
    expect(result.stdout).toContain("https://github.com/acme/skills/pull/7");
  });

  // TEST_SCENARIO: the same key naming another Agent of the account is refused before anything is published, so the command reaches no Agent the tool did not.
  it("publishes nothing for another Agent of the account", async () => {
    const { result, published } = await publishAs([
      sibling.id,
      "--name",
      "brief",
      "--source",
      SOURCE.id,
    ]);
    expect(result.exitCode).not.toBe(0);
    expect(published).toEqual([]);
  });
});
