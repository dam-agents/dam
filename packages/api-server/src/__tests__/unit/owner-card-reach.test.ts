import { describe, it, expect } from "vitest";
import { createOwnerCardReach } from "../../modules/channels/services/owner-card-reach.js";
import { linkAnswersApprovals } from "../../modules/channels/services/identity-link-service.js";

/**
 * TEST_OVERVIEW: Whether an owner can get request cards in Slack. The feature
 * switch decides first, so an owner without it keeps the behavior from before
 * the feature. Then a link has to answer approvals: a sign-in always does, and
 * an email pairing made by the DM Bridge does only in a workspace the operator
 * trusts right now, never when the link names no workspace. The link has to be
 * in a workspace whose install is active.
 */

const TEAM = "T1";
const OTHER = "T2";
const OWNER = "kc|owner-1";

type Link = { source: "oauth" | "email"; teamId: string | null };

function reachFor(opts: {
  links: Link[];
  trusted: string[];
  on?: boolean;
  installs?: { teamId: string; credentialState: "active" | "rejected" }[];
}) {
  return createOwnerCardReach({
    enabledFor: async () => opts.on ?? true,
    approvalLinksOf: async () =>
      opts.links.filter((link) => linkAnswersApprovals(link, opts.trusted)),
    installs: async () =>
      opts.installs ?? [{ teamId: TEAM, credentialState: "active" as const }],
  });
}

describe("owner card reach", () => {
  /**
   * TEST_SCENARIO: The owner paired their mailbox with a member of a workspace
   * the operator trusts, so a card can reach them there.
   */
  it("reaches an owner whose email link names a trusted workspace", async () => {
    const reach = reachFor({
      links: [{ source: "email", teamId: TEAM }],
      trusted: [TEAM],
    });
    expect(await reach.reachOf(OWNER)).toBe("ok");
    expect(await reach.reachOf(OWNER, TEAM)).toBe("ok");
    expect(await reach.reachOf(OWNER, OTHER)).toBe("unlinked");
  });

  /**
   * TEST_SCENARIO: The same email link in a workspace nobody vouched for, and a
   * link the pairing made before it recorded a workspace: neither may answer.
   */
  it("does not reach an owner through an untrusted or team-less email link", async () => {
    const untrusted = reachFor({
      links: [{ source: "email", teamId: TEAM }],
      trusted: [],
    });
    const legacy = reachFor({
      links: [{ source: "email", teamId: null }],
      trusted: [TEAM],
    });
    expect(await untrusted.reachOf(OWNER)).toBe("unlinked");
    expect(await legacy.reachOf(OWNER)).toBe("unlinked");
  });

  /**
   * TEST_SCENARIO: The pairing is stored, and the operator later drops the
   * workspace from the trust list: the link stops counting at once, because
   * the list is read on every check.
   */
  it("stops counting a workspace the operator removes", async () => {
    const trusted = [TEAM];
    const reach = reachFor({
      links: [{ source: "email", teamId: TEAM }],
      trusted,
    });
    expect(await reach.reachOf(OWNER)).toBe("ok");
    trusted.length = 0;
    expect(await reach.reachOf(OWNER)).toBe("unlinked");
  });

  /**
   * TEST_SCENARIO: The owner has the feature off, so nothing reaches them even
   * through a trusted email link: the feature switch is what comes first.
   */
  it("reads off before it reads any link", async () => {
    const reach = reachFor({
      links: [{ source: "email", teamId: TEAM }],
      trusted: [TEAM],
      on: false,
    });
    expect(await reach.reachOf(OWNER)).toBe("off");
  });

  /**
   * TEST_SCENARIO: A link made by signing in answers as before: in any active
   * install's workspace, and with no workspace of its own only while exactly
   * one install can tell which.
   */
  it("counts a sign-in link as before", async () => {
    const oneInstall = reachFor({
      links: [{ source: "oauth", teamId: null }],
      trusted: [],
    });
    const twoInstalls = reachFor({
      links: [{ source: "oauth", teamId: null }],
      trusted: [],
      installs: [
        { teamId: TEAM, credentialState: "active" },
        { teamId: OTHER, credentialState: "active" },
      ],
    });
    expect(await oneInstall.reachOf(OWNER)).toBe("ok");
    expect(await twoInstalls.reachOf(OWNER)).toBe("unlinked");
  });

  /**
   * TEST_SCENARIO: A workspace whose install lost its credential reaches
   * nobody, whichever way the link was made.
   */
  it("needs an active install in the link's workspace", async () => {
    const reach = reachFor({
      links: [{ source: "email", teamId: TEAM }],
      trusted: [TEAM],
      installs: [{ teamId: TEAM, credentialState: "rejected" }],
    });
    expect(await reach.reachOf(OWNER)).toBe("unlinked");
  });
});

describe("linkAnswersApprovals", () => {
  /**
   * TEST_SCENARIO: The one predicate the reach, the card fan-out, the click and
   * `/dam approvals` ask: a sign-in always answers, an email pairing only in a
   * trusted workspace, and a team-less email link never.
   */
  it("answers only for a sign-in or a trusted email pairing", () => {
    expect(linkAnswersApprovals({ source: "oauth", teamId: null }, [])).toBe(
      true,
    );
    expect(
      linkAnswersApprovals({ source: "oauth", teamId: OTHER }, [TEAM]),
    ).toBe(true);
    expect(
      linkAnswersApprovals({ source: "email", teamId: TEAM }, [TEAM]),
    ).toBe(true);
    expect(
      linkAnswersApprovals({ source: "email", teamId: OTHER }, [TEAM]),
    ).toBe(false);
    expect(
      linkAnswersApprovals({ source: "email", teamId: null }, [TEAM]),
    ).toBe(false);
  });
});
