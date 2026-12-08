import { describe, it, expect } from "vitest";
import { configureLogger } from "../../core/logger.js";
import { slackWorkerHarness } from "../helpers/slack-worker.js";

/**
 * TEST_OVERVIEW: `/dam approvals` for an owner whose Slack account the DM
 * Bridge's email pairing linked. The list answers them there only while they
 * have the feature on and the pairing names a trusted workspace, and only when
 * the command comes from that same workspace, because the list carries what
 * the requests send. A link that does not count is told to sign in once, and
 * says why when the reason is a pairing that may not answer there. With the
 * feature off, the command answers exactly as before email pairings counted.
 */

configureLogger({ level: "error", write: () => {} });

const OWNER = "kc|owner-1";
const TEAM = "T1";
const OTHER = "T2";
const BRAND = { name: "Acme", short: "acme" };

const MAIN_SIGN_IN = `Run \`/${BRAND.short} login\` once. Then run \`/${BRAND.short} approvals\` again.`;
const EMAIL_REFUSAL = `Run \`/${BRAND.short} login\` once. Your Slack account here was linked by email, and that link does not verify this account in this workspace, so no card comes to you here, \`/${BRAND.short} approvals\` shows nothing here, and your answers here do not count.`;

async function runApprovals(opts: {
  text?: string;
  source?: "oauth" | "email";
  linkTeamId?: string | null;
  trusted?: string[];
  on?: boolean;
  workspace?: string;
}) {
  const on = { value: opts.on ?? false };
  const h = slackWorkerHarness({
    linkedSub: OWNER,
    linkSource: opts.source ?? "email",
    linkTeamId: opts.linkTeamId ?? null,
    deps: {
      brand: BRAND,
      slackEmailPairingWorkspaces: opts.trusted ?? [],
      ownerRequestsOptIn: {
        mode: "user",
        isOn: async () => on.value,
        set: async (_ownerSub, flag) => {
          on.value = flag;
        },
      },
      ownerRequests: {
        waitingFor: async () => [],
        cards: {
          openCards: async () => [],
          openCardsOf: async () => [],
          saveListButtons: async () => {},
        },
      } as never,
    },
  });
  await h.worker.connect();
  const ack = await h.gw.fireCommand({
    text: opts.text ?? "approvals",
    userId: "U-1",
    channelId: "C1",
    teamId: opts.workspace ?? TEAM,
  });
  return { h, ack };
}

function lastText(h: ReturnType<typeof slackWorkerHarness>) {
  const last = h.gw.readOutbound().at(-1);
  return last && "text" in last ? last.text : undefined;
}

describe("/dam approvals with an email link", () => {
  /**
   * TEST_SCENARIO: The owner has the feature off, so the command answers as it
   * did before an email pairing counted: the same "run login once" text, even
   * for a workspace the operator trusts.
   */
  it("answers as before while the feature is off", async () => {
    const { h, ack } = await runApprovals({
      linkTeamId: TEAM,
      trusted: [TEAM],
      on: false,
    });
    expect(ack).toBe(MAIN_SIGN_IN);
    expect(h.gw.readOutbound()).toEqual([]);
  });

  /**
   * TEST_SCENARIO: The owner has the feature on, and the pairing names a
   * workspace nobody vouched for, so the refusal says why instead of asking
   * them to sign in for no stated reason.
   */
  it("says why an untrusted email link cannot list", async () => {
    const { h, ack } = await runApprovals({
      linkTeamId: OTHER,
      trusted: [TEAM],
      on: true,
    });
    expect(ack).toBe(EMAIL_REFUSAL);
    expect(h.gw.readOutbound()).toEqual([]);
  });

  /**
   * TEST_SCENARIO: The pairing made before links recorded a workspace names
   * none, which can never count, so it is refused with the same reason.
   */
  it("says why a team-less email link cannot list", async () => {
    const { ack } = await runApprovals({
      linkTeamId: null,
      trusted: [TEAM],
      on: true,
    });
    expect(ack).toBe(EMAIL_REFUSAL);
  });

  /**
   * TEST_SCENARIO: The pairing names a trusted workspace, but the command comes
   * from another one, so the owner's requests stay out of that workspace's
   * Slack.
   */
  it("refuses a trusted email link reached from another workspace", async () => {
    const { h, ack } = await runApprovals({
      linkTeamId: TEAM,
      trusted: [TEAM, OTHER],
      on: true,
      workspace: OTHER,
    });
    expect(ack).toBe(EMAIL_REFUSAL);
    expect(h.gw.readOutbound()).toEqual([]);
  });

  /**
   * TEST_SCENARIO: The owner has the feature on and the pairing names a trusted
   * workspace the command comes from, so the command lists their requests
   * instead of refusing.
   */
  it("lists for an email link in its own trusted workspace", async () => {
    const { h, ack } = await runApprovals({
      linkTeamId: TEAM,
      trusted: [TEAM],
      on: true,
    });
    expect(ack).toBe("");
    expect(lastText(h)).toBe("Nothing waits for you.");
  });

  /**
   * TEST_SCENARIO: A link made by signing in answers as it did before, with the
   * feature on or off and in whatever workspace the command comes from.
   */
  it("lists for a sign-in link either way", async () => {
    for (const on of [false, true]) {
      for (const workspace of [TEAM, OTHER]) {
        const { h } = await runApprovals({ source: "oauth", on, workspace });
        expect(lastText(h)).toBe("Nothing waits for you.");
      }
    }
  });
});

describe("/dam approvals on and off", () => {
  /**
   * TEST_SCENARIO: Turning cards on with a trusted email link leaves nothing
   * for the owner to sign in for, so the confirmation does not ask them to;
   * turning them off stops the list answering, so it says so.
   */
  it("describes the state the switch left behind", async () => {
    const on = await runApprovals({
      text: "approvals on",
      linkTeamId: TEAM,
      trusted: [TEAM],
      on: false,
    });
    expect(lastText(on.h)).toBe(
      `Cards are on. When one of your agents needs your answer, you get a card in your DM with the app. Answer it there with its buttons. Run \`/${BRAND.short} approvals off\` to stop the cards.`,
    );
    const off = await runApprovals({
      text: "approvals off",
      linkTeamId: TEAM,
      trusted: [TEAM],
      on: true,
    });
    expect(lastText(off.h)).toBe(
      `Cards are off. Requests wait for you in the app, and \`/${BRAND.short} approvals\` lists them once you run \`/${BRAND.short} login\`. A card whose request still waits stays until the request ends. Run \`/${BRAND.short} approvals on\` to turn cards back on.`,
    );
  });

  /**
   * TEST_SCENARIO: A sign-in link keeps both confirmations as they were: the
   * list still answers after the switch, so nothing asks for a sign-in.
   */
  it("keeps the sign-in confirmations", async () => {
    const off = await runApprovals({
      text: "approvals off",
      source: "oauth",
      on: true,
    });
    expect(lastText(off.h)).toBe(
      `Cards are off. Requests wait for you in the app, and \`/${BRAND.short} approvals\` still lists them. A card whose request still waits stays until the request ends. Run \`/${BRAND.short} approvals on\` to turn cards back on.`,
    );
  });
});
