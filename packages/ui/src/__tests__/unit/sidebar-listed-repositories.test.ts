import type { SessionView } from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  planRepositoryLookups,
  repositoriesOf,
} from "../../modules/sessions/lib/listed-repositories.js";

/**
 * TEST_OVERVIEW: The sidebar's All agents rows show a Session's pull requests
 * from its Agent's own Session list, and only while that Agent is awake. An
 * awake Agent is asked for its first page once, and a row that page does not
 * hold is looked up alone. A sleeping Agent is never asked, and its rows show
 * no pull requests.
 */

const repositories = [
  {
    repository: "acme/web",
    pullRequests: [{ number: 7, state: "open" }],
  },
] as unknown as SessionView["repositories"];

const session = (sessionId: string, withRepos = false) =>
  ({
    sessionId,
    ...(withRepos && { repositories }),
  }) as SessionView;

const row = (agentId: string, sessionId: string) => ({ agentId, sessionId });

describe("pull requests on All agents rows", () => {
  // TEST_SCENARIO: rows of an awake and a sleeping Agent ask for the awake Agent's first page alone, once however many of its rows show.
  it("asks only awake Agents for their first page", () => {
    const plan = planRepositoryLookups(
      [row("awake", "s1"), row("awake", "s2"), row("asleep", "s3")],
      new Set(["awake"]),
      new Map(),
    );
    expect(plan.agents).toEqual(["awake"]);
    expect(plan.sessions).toEqual([]);
  });

  // TEST_SCENARIO: once the first page answers, only a row of an awake Agent that the page does not hold is looked up alone; a sleeping Agent's row never is.
  it("looks up alone a row outside the first page", () => {
    const plan = planRepositoryLookups(
      [row("awake", "s1"), row("awake", "old"), row("asleep", "s3")],
      new Set(["awake"]),
      new Map([["awake", [session("s1")]]]),
    );
    expect(plan.sessions).toEqual([row("awake", "old")]);
  });

  // TEST_SCENARIO: a row reads its pull requests from the first page, or from its own lookup when the page does not hold it.
  it("reads pull requests from the page or the lookup", () => {
    const awake = new Set(["awake"]);
    const pages = new Map([["awake", [session("s1", true)]]]);
    const lookedUp = new Map([["awake:old", session("old", true)]]);
    expect(repositoriesOf(row("awake", "s1"), awake, pages, lookedUp)).toBe(
      repositories,
    );
    expect(repositoriesOf(row("awake", "old"), awake, pages, lookedUp)).toBe(
      repositories,
    );
  });

  // TEST_SCENARIO: an Agent that fell asleep shows no pull requests, even when an earlier answer of it is still at hand.
  it("shows none for a sleeping Agent", () => {
    const pages = new Map([["agent", [session("s1", true)]]]);
    expect(
      repositoriesOf(row("agent", "s1"), new Set(), pages, new Map()),
    ).toBeUndefined();
  });
});
