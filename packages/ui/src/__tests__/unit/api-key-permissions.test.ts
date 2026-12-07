// TEST_OVERVIEW: the permissions a new API key is sent holding, from the boxes ticked in its dialog. The dialog offers each list no more than the server allows there: a person's key no person-only permission, a key made for an Agent only what the `agent` and `parentAgent` roles include. A column counts only what it offers, so a box ticked for a person's key and hidden once the key is made for an Agent neither counts nor makes a read look held. A read that a manage ticked in the same column includes is not sent twice.
import {
  grants,
  type Permission,
  PERMISSIONS,
  refuseAgentKeyScopes,
  refuseUserKeyScopes,
  ROLES,
} from "api-server-api";
import { describe, expect, it } from "vitest";

import { KEY_OFFERS } from "../../modules/api-keys/lib/key-offers.js";
import {
  impliedBy,
  permissionRows,
  sentFrom,
  tickedIn,
} from "../../modules/api-keys/lib/permission-rows.js";

const manageOf = (read: Permission): Permission =>
  read.replace(/:read$/, ":manage") as Permission;

/* UNIT_BOUNDARY_DESCRIPTION: a read a key made for an Agent may hold on that Agent whose manage it may not. */
const read = KEY_OFFERS.itself.find(
  (p) =>
    p.endsWith(":read") &&
    KEY_OFFERS.user.includes(manageOf(p)) &&
    !KEY_OFFERS.itself.includes(manageOf(p)),
) as Permission;
const manage = manageOf(read);

describe("what the dialog offers", () => {
  // TEST_SCENARIO: everything offered for a person's key, and on both lists of an Agent's key, is what the server accepts when it makes the key, so no ticked box is ever refused.
  it("offers only what the server accepts", () => {
    expect(refuseUserKeyScopes(KEY_OFFERS.user)).toBeNull();
    expect(
      refuseAgentKeyScopes({
        itself: KEY_OFFERS.itself,
        subAgents: KEY_OFFERS.subAgents,
      }),
    ).toBeNull();
  });

  // TEST_SCENARIO: nothing a person only signed in may use is offered on any list, and an Agent's lists never offer more than its roles include.
  it("never offers a person-only permission or more than an Agent's role", () => {
    for (const list of Object.values(KEY_OFFERS))
      expect(list.filter((p) => PERMISSIONS[p].signedInOnly)).toEqual([]);
    expect(KEY_OFFERS.itself.filter((p) => !grants(ROLES.agent, p))).toEqual(
      [],
    );
    expect(
      KEY_OFFERS.subAgents.filter((p) => !grants(ROLES.parentAgent, p)),
    ).toEqual([]);
  });

  // TEST_SCENARIO: each row of the grid is one thing, with its read before its manage.
  it("puts a thing's read and manage in one row, read first", () => {
    const rows = permissionRows(["sessions:manage", "sessions:read"]);
    expect(rows).toEqual([
      expect.objectContaining({
        thing: "sessions",
        permissions: ["sessions:read", "sessions:manage"],
      }),
    ]);
  });
});

describe("the permissions a new key is sent holding", () => {
  it("finds a read an Agent's key holds without its manage", () => {
    // TEST_SCENARIO: the table has such a row, so the cases below test something.
    expect(read).toBeDefined();
  });

  it("sends a ticked manage without the read it includes", () => {
    // TEST_SCENARIO: a person's key with manage and read ticked holds manage alone.
    const ticked = tickedIn(new Set([manage, read]), KEY_OFFERS.user);
    expect(sentFrom(ticked)).toEqual([manage]);
  });

  it("drops a manage the column does not offer, and keeps the read it ticked", () => {
    // TEST_SCENARIO: manage and read ticked for a person's key, then the key is made for an Agent: it is sent holding the read, and the read no longer shows as held by the manage.
    const ticked = tickedIn(new Set([manage, read]), KEY_OFFERS.itself);
    expect(ticked.has(manage)).toBe(false);
    expect(impliedBy(ticked, read)).toBe(false);
    expect(sentFrom(ticked)).toEqual([read]);
  });

  it("makes no read look held when only the hidden manage was ticked", () => {
    // TEST_SCENARIO: only manage ticked for a person's key, then the key is made for an Agent: the read shows unticked and nothing is sent.
    const ticked = tickedIn(new Set([manage]), KEY_OFFERS.itself);
    expect(impliedBy(ticked, read)).toBe(false);
    expect(sentFrom(ticked)).toEqual([]);
  });

  it("sends nothing on sub-agents for a person's key", () => {
    // TEST_SCENARIO: boxes ticked in the sub-agents column before the key became a person's key are not sent.
    expect(sentFrom(tickedIn(new Set(KEY_OFFERS.subAgents), []))).toEqual([]);
  });
});
