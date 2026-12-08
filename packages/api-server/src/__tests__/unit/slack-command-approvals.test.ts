import { describe, it, expect } from "vitest";
import { configureLogger } from "../../core/logger.js";
import { slackWorkerHarness } from "../helpers/slack-worker.js";

/**
 * TEST_OVERVIEW: `/dam approvals` for an owner whose Slack account the DM
 * Bridge's email pairing linked. The list answers them there only while they
 * have the feature on and the pairing names a workspace the operator trusts,
 * because the list carries what the requests send. A link that does not count
 * is told to sign in once, and says why in plain words. With the feature off,
 * the command answers exactly as it did before email pairings counted, so a
 * link made by signing in still gets its list.
 */

configureLogger({ level: "error", write: () => {} });

const OWNER = "kc|owner-1";
const TEAM = "T1";
const OTHER = "T2";

const MAIN_SIGN_IN = "Run `/dam login` once. Then run `/dam approvals` again.";
const EMAIL_REFUSAL =
  "Run `/dam login` once. Your Slack account here was linked by email, and that link names no workspace the operator vouches for, so no card comes to you here, `/dam approvals` shows nothing here, and your answers here do not count.";

async function runApprovals(opts: {
  text?: string;
  source?: "oauth" | "email";
  teamId?: string | null;
  trusted?: string[];
  on?: boolean;
}) {
  const h = slackWorkerHarness({
    linkedSub: OWNER,
    linkSource: opts.source ?? "email",
    linkTeamId: opts.teamId ?? null,
    deps: {
      slackEmailPairingWorkspaces: opts.trusted ?? [],
      ownerRequestsOptIn: {
        mode: "user",
        isOn: async () => opts.on ?? false,
        set: async () => {},
      },
      ownerRequests: {
        waitingFor: async () => [],
        cards: {
          openCards: async () => [],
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
      teamId: TEAM,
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
      teamId: OTHER,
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
      teamId: null,
      trusted: [TEAM],
      on: true,
    });
    expect(ack).toBe(EMAIL_REFUSAL);
  });

  /**
   * TEST_SCENARIO: The owner has the feature on and the pairing names a trusted
   * workspace, so the command lists their requests instead of refusing.
   */
  it("lists for an email link in a trusted workspace", async () => {
    const { h, ack } = await runApprovals({
      teamId: TEAM,
      trusted: [TEAM],
      on: true,
    });
    expect(ack).toBe("");
    expect(lastText(h)).toBe("Nothing waits for you.");
  });

  /**
   * TEST_SCENARIO: A link made by signing in answers as it did before, with the
   * feature on or off.
   */
  it("lists for a sign-in link either way", async () => {
    for (const on of [false, true]) {
      const { h } = await runApprovals({ source: "oauth", on });
      expect(lastText(h)).toBe("Nothing waits for you.");
    }
  });
});
