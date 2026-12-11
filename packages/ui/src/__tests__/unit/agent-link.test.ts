// TEST_OVERVIEW: an agent shows the user another Agent by pasting the line `dam agent create --parent` or `dam run` printed, `[<name>](platform://agent?id=<agent id>&session=<session id>)`, into its reply. The chat reads the Agent and the session from that link, and from no other shape, so a link written by hand in any other way never becomes a card.
import { describe, expect, test } from "vitest";

import { parseAgentLink } from "../../modules/agents/lib/agent-link.js";

const ID = "agent-0123456789abcdef";

describe("parseAgentLink", () => {
  // TEST_SCENARIO: `dam run` prints the Agent and its session; `dam agent create --parent` has no session yet and prints the Agent alone. Both are read, in either order of their keys.
  test("reads the Agent, and the session when the link names one", () => {
    expect(parseAgentLink(`platform://agent?id=${ID}&session=sess-1`)).toEqual({
      agentId: ID,
      sessionId: "sess-1",
    });
    expect(parseAgentLink(`platform://agent?session=sess-1&id=${ID}`)).toEqual({
      agentId: ID,
      sessionId: "sess-1",
    });
    expect(parseAgentLink(`platform://agent?id=${ID}`)).toEqual({
      agentId: ID,
      sessionId: null,
    });
    expect(
      parseAgentLink(
        `platform://agent?id=${ID}&session=0b6c1f6e-6c84-4a41-9d3c-5f1d2a7e4b90`,
      ),
    ).toEqual({
      agentId: ID,
      sessionId: "0b6c1f6e-6c84-4a41-9d3c-5f1d2a7e4b90",
    });
  });

  // TEST_SCENARIO: an id that has no Agent's shape, a name in its place, or no id at all names no Agent.
  test("refuses a link with no Agent id", () => {
    expect(parseAgentLink("platform://agent?id=Builder")).toBeNull();
    expect(parseAgentLink("platform://agent?id=agent-0123")).toBeNull();
    expect(
      parseAgentLink(`platform://agent?id=${ID.toUpperCase()}`),
    ).toBeNull();
    expect(parseAgentLink(`platform://agent?id=${ID}x`)).toBeNull();
    expect(parseAgentLink("platform://agent?id=")).toBeNull();
    expect(parseAgentLink("platform://agent?session=sess-1")).toBeNull();
    expect(parseAgentLink("platform://agent?")).toBeNull();
    expect(parseAgentLink("platform://agent")).toBeNull();
  });

  // TEST_SCENARIO: a session id is a plain token; an empty one, or one that carries a path or a script, is refused rather than handed to the chat's route.
  test("refuses a session that is no plain token", () => {
    expect(parseAgentLink(`platform://agent?id=${ID}&session=`)).toBeNull();
    expect(
      parseAgentLink(`platform://agent?id=${ID}&session=..%2Fsettings`),
    ).toBeNull();
    expect(
      parseAgentLink(`platform://agent?id=${ID}&session=%3Cscript%3E`),
    ).toBeNull();
    expect(
      parseAgentLink(`platform://agent?id=${ID}&session=${"a".repeat(129)}`),
    ).toBeNull();
  });

  // TEST_SCENARIO: a key the CLI never prints, or a key given twice, makes the link another shape, and it is refused whole rather than read in part.
  test("refuses other keys and repeated keys", () => {
    expect(parseAgentLink(`platform://agent?id=${ID}&url=x`)).toBeNull();
    expect(parseAgentLink(`platform://agent?id=${ID}&id=${ID}`)).toBeNull();
    expect(
      parseAgentLink(`platform://agent?id=${ID}&session=a&session=b`),
    ).toBeNull();
  });

  // TEST_SCENARIO: only the `platform://agent` scheme is an Agent link; a web address, another platform link or a near miss of the scheme is none.
  test("refuses every other address", () => {
    expect(parseAgentLink(undefined)).toBeNull();
    expect(parseAgentLink("")).toBeNull();
    expect(parseAgentLink(`https://example.com/?id=${ID}`)).toBeNull();
    expect(parseAgentLink(`platform://agents?id=${ID}`)).toBeNull();
    expect(parseAgentLink(`platform://agent/?id=${ID}`)).toBeNull();
    expect(parseAgentLink(`platform://browser?id=${ID}`)).toBeNull();
    expect(parseAgentLink(`PLATFORM://agent?id=${ID}`)).toBeNull();
  });
});
