import { describe, it, expect, vi } from "vitest";
import { createOwnerCardReach } from "../../modules/channels/services/owner-card-reach.js";
import { linkAnswersApprovals } from "../../modules/channels/domain/slack-approval-link.js";

/**
 * TEST_OVERVIEW: Whether an owner can get request cards in Slack. The feature
 * switch decides first, so an owner without it keeps the behavior from before
 * the feature. Then a link has to answer approvals in the workspace its card
 * would go to: a sign-in link always does, and an email pairing made by the DM
 * Bridge only in the trusted workspace it names right now, never when the link
 * names no workspace. The workspace's install has to be active.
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
  const linksOf = vi.fn(async () => opts.links);
  const installs = vi.fn(
    async () =>
      opts.installs ?? [{ teamId: TEAM, credentialState: "active" as const }],
  );
  const reach = createOwnerCardReach({
    enabledFor: async () => opts.on ?? true,
    linksOf,
    installs,
    trustedWorkspaces: opts.trusted,
  });
  return { reach, linksOf, installs };
}

describe("owner card reach", () => {
  /**
   * TEST_SCENARIO: The owner paired their mailbox with a member of a workspace
   * the operator trusts, so a card can reach them there.
   */
  it("reaches an owner whose email link names a trusted workspace", async () => {
    const { reach } = reachFor({
      links: [{ source: "email", teamId: TEAM }],
      trusted: [TEAM],
    });
    expect(await reach.reachOf(OWNER)).toBe("ok");
    expect(await reach.reachOf(OWNER, TEAM)).toBe("ok");
    expect(await reach.reachOf(OWNER, OTHER)).toBe("unlinked");
  });

  /**
   * TEST_SCENARIO: The same email link in a workspace nobody vouched for, and a
   * link the pairing made before it recorded a workspace: neither may answer,
   * even while a single active install would place a sign-in link there.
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
    expect(await untrusted.reach.reachOf(OWNER)).toBe("unlinked");
    expect(await legacy.reach.reachOf(OWNER)).toBe("unlinked");
  });

  /**
   * TEST_SCENARIO: The pairing is stored, and the operator later drops the
   * workspace from the trust list: the link stops counting at once, because
   * the list is read on every check.
   */
  it("stops counting a workspace the operator removes", async () => {
    const trusted = [TEAM];
    const { reach } = reachFor({
      links: [{ source: "email", teamId: TEAM }],
      trusted,
    });
    expect(await reach.reachOf(OWNER)).toBe("ok");
    trusted.length = 0;
    expect(await reach.reachOf(OWNER)).toBe("unlinked");
  });

  /**
   * TEST_SCENARIO: The owner has the feature off, so nothing reaches them even
   * through a trusted email link: the switch decides before any link is read.
   */
  it("reads off before it reads any link or install", async () => {
    const { reach, linksOf, installs } = reachFor({
      links: [{ source: "email", teamId: TEAM }],
      trusted: [TEAM],
      on: false,
    });
    expect(await reach.reachOf(OWNER)).toBe("off");
    expect(linksOf).not.toHaveBeenCalled();
    expect(installs).not.toHaveBeenCalled();
  });

  /**
   * TEST_SCENARIO: A link made by signing in answers as before: in any active
   * install's workspace and whatever the trust list says, and with no workspace
   * of its own only while exactly one install can tell which.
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
    const elsewhere = reachFor({
      links: [{ source: "oauth", teamId: OTHER }],
      trusted: [],
      installs: [
        { teamId: TEAM, credentialState: "active" },
        { teamId: OTHER, credentialState: "active" },
      ],
    });
    expect(await oneInstall.reach.reachOf(OWNER)).toBe("ok");
    expect(await twoInstalls.reach.reachOf(OWNER)).toBe("unlinked");
    expect(await elsewhere.reach.reachOf(OWNER)).toBe("ok");
  });

  /**
   * TEST_SCENARIO: A workspace whose install lost its credential reaches
   * nobody, whichever way the link was made.
   */
  it("needs an active install in the link's workspace", async () => {
    const { reach } = reachFor({
      links: [{ source: "email", teamId: TEAM }],
      trusted: [TEAM],
      installs: [{ teamId: TEAM, credentialState: "rejected" }],
    });
    expect(await reach.reachOf(OWNER)).toBe("unlinked");
  });
});

describe("linkAnswersApprovals", () => {
  /**
   * TEST_SCENARIO: The one rule the reach, the card fan-out, the click and
   * `/dam approvals` ask: a sign-in link answers in any workspace, an email link
   * only in the trusted workspace it names, and a source added later answers
   * nothing until the rule names it.
   */
  it("answers only for a sign-in or a trusted email link in its workspace", () => {
    expect(
      linkAnswersApprovals({ source: "oauth", teamId: null }, "", []),
    ).toBe(true);
    expect(
      linkAnswersApprovals({ source: "oauth", teamId: OTHER }, TEAM, []),
    ).toBe(true);
    expect(
      linkAnswersApprovals({ source: "email", teamId: TEAM }, TEAM, [TEAM]),
    ).toBe(true);
    expect(
      linkAnswersApprovals({ source: "email", teamId: TEAM }, OTHER, [TEAM]),
    ).toBe(false);
    expect(
      linkAnswersApprovals({ source: "email", teamId: TEAM }, "", [TEAM]),
    ).toBe(false);
    expect(
      linkAnswersApprovals({ source: "email", teamId: OTHER }, TEAM, [TEAM]),
    ).toBe(false);
    expect(
      linkAnswersApprovals({ source: "email", teamId: null }, TEAM, [TEAM]),
    ).toBe(false);
    expect(
      linkAnswersApprovals({ source: "telegram", teamId: TEAM }, TEAM, [TEAM]),
    ).toBe(false);
  });
});
