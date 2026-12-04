// TEST_OVERVIEW: the scopes a new API key is sent holding, from the boxes ticked in its dialog. A column counts only the scopes it offers, so a box ticked for an owner key and hidden once the key becomes an Agent key neither counts nor makes a read look held. A read that a manage ticked in the same column includes is not sent twice.
import { AGENT_KEY_SCOPES, KEY_SCOPES, type Scope } from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  impliedBy,
  sentFrom,
  tickedIn,
} from "../../modules/api-keys/lib/scope-rows.js";

const manageOf = (read: Scope): Scope =>
  read.replace(/:read$/, ":manage") as Scope;

/* UNIT_BOUNDARY_DESCRIPTION: a read an Agent key may hold on its own Agent whose manage it may not. */
const read = AGENT_KEY_SCOPES.itself.find(
  (scope) =>
    scope.endsWith(":read") &&
    KEY_SCOPES.includes(manageOf(scope)) &&
    !AGENT_KEY_SCOPES.itself.includes(manageOf(scope)),
) as Scope;
const manage = manageOf(read);

describe("the scopes a new key is sent holding", () => {
  it("finds a read an Agent key holds without its manage", () => {
    // TEST_SCENARIO: the table has such a row, so the cases below test something.
    expect(read).toBeDefined();
  });

  it("sends a ticked manage without the read it includes", () => {
    // TEST_SCENARIO: an owner key with manage and read ticked holds manage alone.
    const ticked = tickedIn(new Set([manage, read]), KEY_SCOPES);
    expect(sentFrom(ticked)).toEqual([manage]);
  });

  it("drops a manage the column does not offer, and keeps the read it ticked", () => {
    // TEST_SCENARIO: manage and read ticked for an owner key, then the key becomes an Agent key: it is sent holding the read, and the read no longer shows as held by the manage.
    const ticked = tickedIn(new Set([manage, read]), AGENT_KEY_SCOPES.itself);
    expect(ticked.has(manage)).toBe(false);
    expect(impliedBy(ticked, read)).toBe(false);
    expect(sentFrom(ticked)).toEqual([read]);
  });

  it("makes no read look held when only the hidden manage was ticked", () => {
    // TEST_SCENARIO: only manage ticked for an owner key, then the key becomes an Agent key: the read shows unticked and nothing is sent.
    const ticked = tickedIn(new Set([manage]), AGENT_KEY_SCOPES.itself);
    expect(impliedBy(ticked, read)).toBe(false);
    expect(sentFrom(ticked)).toEqual([]);
  });

  it("sends nothing on sub-agents for an owner key", () => {
    // TEST_SCENARIO: boxes ticked in the sub-agents column before the key became an owner key are not sent.
    expect(sentFrom(tickedIn(new Set(AGENT_KEY_SCOPES.subAgents), []))).toEqual(
      [],
    );
  });
});
