// TEST_OVERVIEW: a prompt a parent sends into its sub-agent is stamped with the parent's id and no email, so the chat and the session lists name that Sender by the parent's name from the Agents the viewer lists, or "An agent" when the viewer does not list the parent; never by its id, the owner's email or "Someone else". People keep their names as before.
import type { AgentAccess } from "api-server-api";
import { describe, expect, it } from "vitest";

import { senderNames } from "../../modules/sessions/lib/sender-names.js";

const OWNER = { sub: "owner-sub", email: "owner@example.com" };
const PARENT_ID = "agent-00000000000000p1";
const PARENT = { sub: PARENT_ID };
const OWNER_KEY = { sub: "owner-sub" };

const owner: AgentAccess = { role: "owner", editors: [], permissions: [] };
const editor: AgentAccess = {
  role: "editor",
  ownerEmail: "owner@example.com",
  editors: [],
  permissions: [],
};

const listed = { id: PARENT_ID, name: "Planner" };
const unlisted = { id: PARENT_ID, name: null };

describe("sender names", () => {
  // TEST_SCENARIO: the owner reads a session of a sub-agent its parent started; the row and the divider name the parent by its name.
  it("names a parent the viewer lists by its name", () => {
    const names = senderNames(OWNER.sub, owner, listed);
    expect(names.otherName(PARENT)).toBe("Planner");
    expect(names.nameOf(PARENT)).toBe("Planner");
  });

  // TEST_SCENARIO: an editor of the sub-agent who does not list its parent reads "An agent", not the owner's email and not the parent's id.
  it("names a parent the viewer does not list as an agent", () => {
    const names = senderNames("editor-sub", editor, unlisted);
    expect(names.otherName(PARENT)).toBe("An agent");
  });

  // TEST_SCENARIO: a Sender with no email who is not the parent signed in with the owner's key, so an editor still reads the owner's email and the owner reads "You".
  it("keeps the owner's key as the owner", () => {
    expect(senderNames("editor-sub", editor, listed).nameOf(OWNER_KEY)).toBe(
      "owner@example.com",
    );
    expect(senderNames(OWNER.sub, owner, listed).otherName(OWNER_KEY)).toBe(
      null,
    );
  });

  // TEST_SCENARIO: in an Agent with no parent, a Sender with no email is a person with a key, as before.
  it("names no agent where there is no parent", () => {
    expect(senderNames(OWNER.sub, owner).otherName(PARENT)).toBe(
      "Someone else",
    );
  });
});
