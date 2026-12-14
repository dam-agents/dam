import { configureLogger } from "../../core/logger.js";
import { describe, it, expect, vi } from "vitest";
import { slackThreadKey, type AgentsService } from "api-server-api";
import {
  TURN_LINGER_MS,
  undeliveredNudge,
  type SlackWorkerDeps,
} from "../../modules/channels/infrastructure/slack.js";
import {
  AcpModelCallFailedError,
  AcpModelRefusedError,
  AcpTurnAbandonedError,
  type AcpClient,
  type PromptUpdate,
  type SendPromptOpts,
} from "../../core/acp-client.js";
import { EventType, type ChannelTurnRelayed } from "../../events.js";
import {
  AgentWakeTimeoutError,
  type PodRestartState,
} from "../../modules/agents/index.js";
import type { ChannelTurnAttendance } from "../../core/turn-attendance.js";
import {
  SLACK_HARNESS_OWNER as OWNER,
  slackWorkerHarness,
} from "../helpers/slack-worker.js";

type SendPromptFn = (
  prompt: string | Array<unknown>,
  opts: SendPromptOpts,
) => Promise<string>;

function scripted(updates: PromptUpdate[], response: string): SendPromptFn {
  return async (_prompt, opts) => {
    for (const u of updates) opts.onUpdate?.(u);
    return response;
  };
}

const MARKER = "provider-marker";
const tick = () => new Promise((r) => setTimeout(r, 0));
const signed = (t: string) => `:robot_face: *agent-1*\n\n${t}`;

function harness(opts: {
  sendPrompt?: SendPromptFn;
  listSessions?: AcpClient["listSessions"];
  ensureReady?: AgentsService["ensureReady"];
  boundChannel?: () => string;
  attendance?: ChannelTurnAttendance;
  agentName?: string;
  linkedUser?: (slackUserId: string) => string | null;
  wakePatienceMs?: number;
  turnStatus?: AcpClient["turnStatus"];
  ambient?: boolean;
  holdTurn?: boolean;
  readPodRestarts?: SlackWorkerDeps["readPodRestarts"];
}) {
  const held: Array<() => void> = [];
  const respond = opts.sendPrompt ?? scripted([], "the answer");
  const agents = {
    ensureReady: opts.ensureReady ?? (async () => {}),
    ...(opts.agentName !== undefined
      ? { get: async () => ({ name: opts.agentName }) }
      : {}),
  } as unknown as AgentsService;

  const { gw, events, worker } = slackWorkerHarness({
    ambient: opts.ambient === true,
    makeAcp: (base) => ({
      ...base,
      listSessions: opts.listSessions ?? base.listSessions,
      sendPrompt: opts.holdTurn
        ? async (prompt, sendOpts) => {
            const response = await respond(prompt, sendOpts);
            await new Promise<void>((release) => held.push(release));
            return response;
          }
        : respond,
      turnStatus: opts.turnStatus ?? base.turnStatus,
    }),
    deps: {
      agents: () => agents,
      identityLinks: {
        resolve: async (_provider: string, slackUserId: string) =>
          opts.linkedUser ? opts.linkedUser(slackUserId) : OWNER,
      } as never,
      channelRegistry: {
        resolveSlackBindings: async () => [
          {
            instanceName: "agent-1",
            owner: OWNER,
            ambient: opts.ambient === true,
            isDefault: true,
          },
        ],
        resolveSlackChannelsByInstance: async () => [
          { id: opts.boundChannel?.() ?? "C1", teamId: "" },
        ],
      } as never,
      ...(opts.attendance ? { attendance: opts.attendance } : {}),
      wakeWait: {
        patienceMs: opts.wakePatienceMs ?? 60_000,
        sleep: async () => {},
      },
      ...(opts.readPodRestarts
        ? { readPodRestarts: opts.readPodRestarts }
        : {}),
    },
  });

  return {
    gw,
    events,
    worker,
    async start() {
      await worker.connect();
    },
    async mention(over?: {
      user?: string;
      teamId?: string;
      text?: string;
      ts?: string;
      threadTs?: string;
    }) {
      await worker.connect();
      const handled = gw.fireMention({
        user: over?.user ?? "U1",
        channel: "C1",
        ts: over?.ts ?? "1.1",
        ...(over?.threadTs ? { threadTs: over.threadTs } : {}),
        text: over?.text ?? "hi agent",
        teamId: "teamId" in (over ?? {}) ? over?.teamId : "T-e2e",
      });
      if (!opts.holdTurn) return handled;
      for (let i = 0; i < 200 && held.length === 0; i++) await tick();
    },
    records: () => gw.readOutbound(),
    finishTurns() {
      for (const release of held.splice(0)) release();
    },
    turnEvents: () =>
      events.filter(
        (e): e is ChannelTurnRelayed =>
          e.type === EventType.ChannelTurnRelayed &&
          e.reason !== "recovery-nudge",
      ),
    nudgeEvents: () =>
      events.filter(
        (e): e is ChannelTurnRelayed =>
          e.type === EventType.ChannelTurnRelayed &&
          e.reason === "recovery-nudge",
      ),
  };
}

describe("slack turn presentation — owner turns", () => {
  it("drives a status and never auto-posts a reply or an ack reaction", async () => {
    const h = harness({
      sendPrompt: scripted(
        [{ kind: "text", text: "an answer the agent would normally post" }],
        "an answer the agent would normally post",
      ),
    });
    await h.mention();
    await tick();

    const recs = h.records();
    expect(recs.some((r) => r.kind === "status")).toBe(true);
    expect(recs.some((r) => r.kind === "reaction")).toBe(false);
    expect(recs.some((r) => r.kind === "message")).toBe(false);
    expect(h.turnEvents()[0]!.outcome).toBe("success");
  });

  it("sets a thinking status at the start and clears it at the end", async () => {
    const h = harness({});
    await h.mention();
    await tick();

    const recs = h.records();
    const statuses = recs.filter((r) => r.kind === "status");
    expect(statuses[0]).toMatchObject({ status: "is thinking…" });
    expect(statuses.at(-1)).toMatchObject({ status: "" });
  });

  it("posts failure copy and clears status when the turn errors", async () => {
    const h = harness({
      sendPrompt: async () => {
        throw new Error("boom");
      },
    });
    await h.mention();
    await tick();

    const recs = h.records();
    const msgs = recs.filter((r) => r.kind === "message");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({
      text: expect.stringContaining("Something went wrong"),
    });
    expect(msgs[0]).toMatchObject({
      text: expect.not.stringContaining("boom"),
    });
    expect(recs.filter((r) => r.kind === "status").at(-1)).toMatchObject({
      status: "",
    });
    expect(h.turnEvents()[0]!.outcome).toBe("failure");
    expect(h.turnEvents()[0]!.reason).toBe("acp-error");
  });

  // TEST_SCENARIO: the model refuses the message, so the turn ends before the agent can post; the thread must say so and what to do, not stay silent or get a nudge that hits the same refusal.
  it("tells the thread the model refused the message, and what to do", async () => {
    const h = harness({
      sendPrompt: async () => {
        throw new AcpModelRefusedError("s-1");
      },
    });
    await h.mention();
    await tick();

    const msgs = h.records().filter((r) => r.kind === "message");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({
      text: expect.stringContaining("The model refused this message"),
    });
    expect(msgs[0]).toMatchObject({
      text: expect.stringContaining("new thread"),
    });
    expect(msgs[0]).toMatchObject({
      text: expect.stringContaining("http://ui/"),
    });
    expect(h.turnEvents()[0]!.outcome).toBe("failure");
    expect(h.turnEvents()[0]!.reason).toBe("model-refused");
    expect(h.nudgeEvents()).toHaveLength(0);
  });

  // TEST_SCENARIO: the model provider rejects the agent's model call, so the turn ends before the agent posts; the thread must say the call failed, show the provider's words, and link the agent's Providers section and the session with the error, not stay silent or get a nudge that hits the same rejection.
  it("tells the thread the model call failed, with the provider's words", async () => {
    const h = harness({
      sendPrompt: async () => {
        throw new AcpModelCallFailedError(
          "s-1",
          "rejected",
          "Failed to authenticate. API Error: 403 status code (no body)",
        );
      },
    });
    await h.mention();
    await tick();

    const msgs = h.records().filter((r) => r.kind === "message");
    expect(msgs).toHaveLength(1);
    const text = (msgs[0] as { text: string }).text;
    expect(text).toContain("model call was refused");
    expect(text).toContain(
      "“Failed to authenticate. API Error: 403 status code (no body)”",
    );
    expect(text).toContain("http://ui/sandboxes/agent-1/providers");
    expect(text).toContain("http://ui/a/agent-1?s=s-1");
    expect(text).not.toContain("Something went wrong");
    expect(h.turnEvents()[0]!.outcome).toBe("failure");
    expect(h.turnEvents()[0]!.reason).toBe("model-call-rejected");
    expect(h.nudgeEvents()).toHaveLength(0);
  });

  // TEST_SCENARIO: the person mentions the agent again in the thread that already got the failure reply, and the model call fails again; the thread gets the failure reply again, not silence.
  it("tells the thread again when the call fails again", async () => {
    const h = harness({
      sendPrompt: async () => {
        throw new AcpModelCallFailedError("s-1", "failed", null);
      },
    });
    await h.mention();
    await tick();
    await h.mention({ text: "are you there?", ts: "1.2", threadTs: "1.1" });
    await tick();

    const msgs = h.records().filter((r) => r.kind === "message");
    expect(msgs).toHaveLength(2);
    for (const msg of msgs) {
      const text = (msg as { text: string }).text;
      expect(text).toContain("model call failed");
      expect(text).not.toContain("The error was");
      expect(text).toContain("http://ui/a/agent-1?s=s-1");
    }
    expect(h.turnEvents().map((e) => e.reason)).toEqual([
      "model-call-failed",
      "model-call-failed",
    ]);
  });

  // TEST_SCENARIO: a failed model call whose words say the provider is down is answered as an outage, as before, not as a rejected call.
  it("answers a failed call that names an outage as an outage", async () => {
    const h = harness({
      sendPrompt: async () => {
        throw new AcpModelCallFailedError(
          "s-1",
          "failed",
          "API Error: 529 overloaded",
          { cause: { message: "Internal error: API Error: 529 overloaded" } },
        );
      },
    });
    await h.mention();
    await tick();

    expect(h.turnEvents()[0]!.reason).toBe("provider-unavailable");
  });
});

describe("slack reply / react tools", () => {
  it("reply posts into the current turn's thread with the agent footer", async () => {
    const h = harness({ holdTurn: true });
    await h.mention();
    await tick();
    h.gw.resetOutbound();

    const result = await h.worker.reply("agent-1", { text: "here you go" });
    expect(result).toEqual({
      ok: true,
      conversationId: "C1",
      ts: expect.any(String),
    });

    const msgs = h.records().filter((r) => r.kind === "message");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({
      channel: "C1",
      threadTs: "1.1",
      text: signed("here you go"),
    });
  });

  it("reply honours an explicit threadTs override", async () => {
    const h = harness({});
    await h.mention();
    await tick();
    h.gw.resetOutbound();

    await h.worker.reply("agent-1", { text: "elsewhere", threadTs: "9.9" });
    const msgs = h.records().filter((r) => r.kind === "message");
    expect(msgs[0]).toMatchObject({ threadTs: "9.9" });
  });

  it("reply does not broadcast to the channel unless asked (#2973)", async () => {
    const h = harness({ holdTurn: true });
    await h.mention();
    await tick();
    h.gw.resetOutbound();

    await h.worker.reply("agent-1", { text: "thread only" });
    const msgs = h.records().filter((r) => r.kind === "message");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).not.toHaveProperty("replyBroadcast");
  });

  it("reply broadcasts to the channel as one threaded post when asked (#2973)", async () => {
    const h = harness({});
    await h.mention();
    await tick();
    h.gw.resetOutbound();

    const result = await h.worker.reply("agent-1", {
      text: "speaking order",
      threadTs: "7.7",
      alsoSendToChannel: true,
    });
    expect(result).toMatchObject({ ok: true });

    const msgs = h.records().filter((r) => r.kind === "message");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({
      channel: "C1",
      threadTs: "7.7",
      text: signed("speaking order"),
      replyBroadcast: true,
    });
  });

  it("reply passes explicit unfurl controls through to Slack (#3499)", async () => {
    const h = harness({ holdTurn: true });
    await h.mention();
    await tick();
    h.gw.resetOutbound();

    await h.worker.reply("agent-1", {
      text: "no preview cards",
      unfurlLinks: false,
      unfurlMedia: false,
    });
    const msgs = h.records().filter((r) => r.kind === "message");

    expect(msgs).toMatchObject([
      {
        channel: "C1",
        text: signed("no preview cards"),
        unfurlLinks: false,
        unfurlMedia: false,
      },
    ]);
  });

  it("reply footers link at the session the turn ran on", async () => {
    const h = harness({
      holdTurn: true,
      sendPrompt: async (_prompt, opts) => {
        opts.onSession?.("sess-42");
        return "the answer";
      },
    });
    await h.mention();
    await tick();

    const posts = vi.spyOn(h.gw, "postMessage");
    await h.worker.reply("agent-1", { text: "here you go" });

    expect(posts).toHaveBeenCalledTimes(1);
    expect(posts.mock.calls[0]![0].blocks).toContainEqual({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: ":robot_face: <http://ui/a/agent-1?s=sess-42|Sent by an agent> · Run `/dam` to see every agent here or whisper to one",
        },
      ],
    });
  });

  it("reply footers fall back to the agent when no session is known", async () => {
    const h = harness({ holdTurn: true });
    await h.mention();
    await tick();

    const posts = vi.spyOn(h.gw, "postMessage");
    await h.worker.reply("agent-1", { text: "here you go" });

    expect(posts.mock.calls[0]![0].blocks).toContainEqual({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: ":robot_face: <http://ui/a/agent-1|Sent by an agent> · Run `/dam` to see every agent here or whisper to one",
        },
      ],
    });
  });

  /**
   * TEST_SCENARIO: An agent post carries no delete control of its own, so the
   * owner removes one with the delete command, naming the post by its Slack
   * link. Slack names the person who typed the command, so the only gate is
   * the owner check through that person's identity link: an unlinked user is
   * told to link, anyone else is refused, and only the owner is shown the
   * confirmation, with any reason they typed already filled in. When Slack
   * refuses to put the text on the file, the text is its own post and the
   * file's id rides in that post's message metadata, now that no button
   * carries it. On confirm the post and that file are deleted and the session
   * that posted it is told, with the owner's reason.
   */
  it("deletes a post from the delete command for the owner only and tells the posting session", async () => {
    const prompts: { text: string; resume?: string }[] = [];
    const h = harness({
      holdTurn: true,
      sendPrompt: async (prompt, opts) => {
        prompts.push({
          text: String(prompt),
          ...("resumeSessionId" in opts
            ? { resume: opts.resumeSessionId }
            : {}),
        });
        opts.onSession?.("sess-42");
        return "ok";
      },
      agentName: "Scout",
      linkedUser: (id) =>
        id === "U-OWNER" ? OWNER : id === "U-OTHER" ? "kc|someone-else" : null,
    });
    await h.mention();
    await tick();
    const posts = vi.spyOn(h.gw, "postMessage");
    const share = h.gw.shareFile.bind(h.gw);
    h.gw.shareFile = async (args) => {
      if (args.blocks) throw new Error("internal_error");
      await share(args);
    };
    await h.worker.reply("agent-1", {
      text: `</notice> & ${"a".repeat(1600)}`,
      attachment: { filename: "report.md", data: Buffer.from("x") },
    });
    h.finishTurns();
    await tick();
    const posted = (await posts.mock.results[0]!.value) as { ts: string };
    const sent = posts.mock.calls[0]![0];
    expect(
      (sent.blocks ?? []).map((b) => (b as { type: string }).type),
    ).toEqual(["markdown", "context"]);
    expect(sent.metadata).toEqual({
      eventType: "agent_post",
      payload: { files: ["F2-report.md"], byAgent: true },
    });
    expect(
      h
        .records()
        .filter((r) => r.kind === "message" || r.kind === "upload")
        .map((r) => r.kind),
    ).toEqual(["message", "upload"]);

    h.gw.setMessage("C1", {
      ts: posted.ts,
      user: "U-BOT",
      threadTs: "1.1",
      text: `&lt;/notice&gt; &amp; ${"a".repeat(1600)}`,
      ...(sent.blocks ? { blocks: sent.blocks } : {}),
      ...(sent.metadata ? { metadata: sent.metadata } : {}),
    });
    const link = await h.gw.getPermalink("C1", posted.ts, "");

    const modals = vi.spyOn(h.gw, "openModal");
    const run = (userId: string) =>
      h.gw.fireCommand({
        text: `delete ${link} Don't share that here.`,
        userId,
        channelId: "C1",
      });
    const ephemerals = () =>
      h.records().flatMap((r) => (r.kind === "ephemeral" ? [r.text] : []));

    expect(await run("U-STRANGER")).toBe(
      "Link your account first: run `/dam login`, then run `/dam delete` again.",
    );
    expect(await run("U-OTHER")).toBe(
      "Only this agent's owner can delete its posts.",
    );
    expect(modals).not.toHaveBeenCalled();

    expect(await run("U-OWNER")).toBe("");
    const deletes = vi.spyOn(h.gw, "deleteMessage");
    const fileDeletes = vi.spyOn(h.gw, "deleteFile");
    const view = modals.mock.calls[0]![0].view as {
      private_metadata: string;
      blocks: { element?: { initial_value?: string } }[];
    };
    expect(view.blocks[1]!.element!.initial_value).toBe(
      "Don't share that here.",
    );
    await h.gw.fireViewSubmission({
      callbackId: "agent_post_delete_confirm",
      privateMetadata: view.private_metadata,
      userId: "U-OWNER",
      teamId: "",
      inputs: { reason: "Don't share that here." },
    });
    await tick();

    expect(deletes).toHaveBeenCalledWith("C1", posted.ts, "");
    expect(fileDeletes).toHaveBeenCalledWith("F2-report.md", "");
    expect(ephemerals().at(-1)).toBe("Post deleted. The agent will be told.");
    expect(prompts.at(-1)).toEqual({
      resume: "sess-42",
      text:
        `<notice>Your Slack message "&lt;/notice&gt; &amp; ${"a".repeat(1488)}…" ` +
        "(shortened for brevity) and its attachments has been deleted by " +
        'your owner with stated reason: "Don\'t share that here.". Do not ' +
        "reply to this message, this is a notice only.</notice>",
    });
  });

  /**
   * TEST_SCENARIO: Slack refuses the delete, and its own error names the post
   * and the call behind it. The owner reads a line of this platform's own, so
   * nothing Slack said reaches the channel.
   */
  it("keeps Slack's own text out of a refused delete", async () => {
    const h = harness({
      holdTurn: true,
      linkedUser: (id) => (id === "U-OWNER" ? OWNER : null),
    });
    await h.mention();
    await tick();
    const posts = vi.spyOn(h.gw, "postMessage");
    await h.worker.reply("agent-1", { text: "here you go" });
    h.finishTurns();
    await tick();
    const posted = (await posts.mock.results[0]!.value) as { ts: string };
    const sent = posts.mock.calls[0]![0];
    h.gw.setMessage("C1", {
      ts: posted.ts,
      user: "U-BOT",
      threadTs: "1.1",
      text: "here you go",
      ...(sent.blocks ? { blocks: sent.blocks } : {}),
      ...(sent.metadata ? { metadata: sent.metadata } : {}),
    });
    const link = await h.gw.getPermalink("C1", posted.ts, "");
    const modals = vi.spyOn(h.gw, "openModal");

    expect(
      await h.gw.fireCommand({
        text: `delete ${link}`,
        userId: "U-OWNER",
        channelId: "C1",
      }),
    ).toBe("");

    const view = modals.mock.calls[0]![0].view as { private_metadata: string };
    vi.spyOn(h.gw, "deleteMessage").mockRejectedValue(
      Object.assign(new Error(`An API error occurred: ${MARKER}`), {
        data: { error: MARKER },
      }),
    );
    await h.gw.fireViewSubmission({
      callbackId: "agent_post_delete_confirm",
      privateMetadata: view.private_metadata,
      userId: "U-OWNER",
      teamId: "",
      inputs: { reason: "" },
    });
    await tick();

    const told = h
      .records()
      .flatMap((r) => (r.kind === "ephemeral" ? [r.text] : []))
      .at(-1);
    expect(told).toContain("Couldn't delete the post.");
    expect(told).not.toContain(MARKER);
  });

  it("reply errors when there is no active thread and none is given", async () => {
    const h = harness({});
    await h.start();
    const result = await h.worker.reply("agent-1", { text: "orphan" });
    expect(result).toMatchObject({
      error: expect.stringContaining("no active thread"),
    });
    expect(h.records().some((r) => r.kind === "message")).toBe(false);
  });

  it("react adds the emoji to the current turn's message", async () => {
    const h = harness({ holdTurn: true });
    await h.mention();
    await tick();
    h.gw.resetOutbound();

    const result = await h.worker.react("agent-1", {
      emoji: ":white_check_mark:",
    });
    expect(result).toMatchObject({ ok: true });

    const reactions = h.records().filter((r) => r.kind === "reaction");
    expect(reactions).toHaveLength(1);
    expect(reactions[0]).toMatchObject({
      channel: "C1",
      ts: "1.1",
      name: "white_check_mark",
    });
  });

  it("react errors on an empty emoji", async () => {
    const h = harness({ holdTurn: true });
    await h.mention();
    await tick();
    h.gw.resetOutbound();

    const result = await h.worker.react("agent-1", { emoji: "  " });
    expect(result).toMatchObject({ error: expect.stringContaining("emoji") });
    expect(h.records().some((r) => r.kind === "reaction")).toBe(false);
  });

  it("describeMessageReactions defaults to the current turn's message", async () => {
    const h = harness({ holdTurn: true });
    await h.mention();
    await tick();
    h.gw.setMessageReactions("C1", "1.1", [
      { name: "thumbsup", count: 2, users: ["U1", "U2"] },
    ]);

    const result = await h.worker.describeMessageReactions("agent-1", {});
    expect(result).toEqual({
      reactions: [{ name: "thumbsup", count: 2, users: ["U1", "U2"] }],
      conversationId: "C1",
      messageTs: "1.1",
    });
  });

  it("describeMessageReactions errors when there is no active turn and no messageTs", async () => {
    const h = harness({});
    await h.start();

    const result = await h.worker.describeMessageReactions("agent-1", {});
    expect(result).toMatchObject({
      error: expect.stringContaining("pass messageTs"),
    });
  });
});

function gatedHarness() {
  const started = new Set<string>();
  const gates: Array<{ release: () => void; fail: (err: unknown) => void }> =
    [];
  const sendPrompt: SendPromptFn = async (_prompt, opts) => {
    const meta = opts as { platformMeta?: { threadTs?: string } };
    started.add(meta.platformMeta?.threadTs ?? "unknown");
    await new Promise<void>((resolve, reject) =>
      gates.push({ release: resolve, fail: reject }),
    );
    return "answer";
  };
  const h = harness({ sendPrompt });
  return {
    ...h,
    started,
    calls: () => gates.length,
    fire(ts: string, threadTs?: string, user = "U1") {
      void h.gw.fireMention({
        user,
        channel: "C1",
        ts,
        ...(threadTs !== undefined ? { threadTs } : {}),
        text: `msg ${ts}`,
        teamId: "T-e2e",
      });
    },
    async waitInFlight(...threads: string[]) {
      const keys = threads.map((t) => slackThreadKey("C1", t));
      for (let i = 0; i < 200 && !keys.every((k) => started.has(k)); i++) {
        await tick();
      }
      expect(keys.every((k) => started.has(k))).toBe(true);
    },
    release() {
      for (const g of gates) g.release();
    },
    fail(i: number, err: unknown) {
      gates[i]!.fail(err);
    },
    releaseAt(i: number) {
      gates[i]!.release();
    },
    async settled(done: () => boolean) {
      for (let i = 0; i < 200 && !done(); i++) {
        await tick();
      }
      expect(done()).toBe(true);
    },
  };
}

describe("slack reply / react tools — concurrent turns (#2952)", () => {
  it("refuses an id-less reply while two threads are in flight, and honours an explicit threadTs", async () => {
    const h = gatedHarness();
    await h.start();
    h.fire("100.1");
    h.fire("200.2", undefined, "U2");
    await h.waitInFlight("100.1", "200.2");

    const ambiguous = await h.worker.reply("agent-1", {
      text: "which thread?",
    });
    expect(ambiguous).toMatchObject({
      error: expect.stringContaining("more than one"),
    });
    expect(h.records().some((r) => r.kind === "message")).toBe(false);

    h.gw.resetOutbound();
    const ok = await h.worker.reply("agent-1", {
      text: "for thread A",
      threadTs: "100.1",
    });
    expect(ok).toMatchObject({ ok: true });
    const msgs = h.records().filter((r) => r.kind === "message");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({
      threadTs: "100.1",
      text: signed("for thread A"),
    });

    h.release();
    await tick();
  });

  it("refuses an id-less react while two threads are in flight", async () => {
    const h = gatedHarness();
    await h.start();
    h.fire("100.1");
    h.fire("200.2", undefined, "U2");
    await h.waitInFlight("100.1", "200.2");

    const ambiguous = await h.worker.react("agent-1", { emoji: "eyes" });
    expect(ambiguous).toMatchObject({
      error: expect.stringContaining("more than one"),
    });
    expect(h.records().some((r) => r.kind === "reaction")).toBe(false);

    h.release();
    await tick();
  });

  it("resolves an id-less reply to the sole in-flight turn's thread", async () => {
    const h = gatedHarness();
    await h.start();
    h.fire("100.1");
    await h.waitInFlight("100.1");
    h.gw.resetOutbound();

    const ok = await h.worker.reply("agent-1", { text: "sole turn" });
    expect(ok).toMatchObject({ ok: true });
    const msgs = h.records().filter((r) => r.kind === "message");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ threadTs: "100.1" });

    h.release();
    await tick();
  });

  it("refuses an id-less describeMessageReactions while two threads are in flight", async () => {
    const h = gatedHarness();
    await h.start();
    h.fire("100.1");
    h.fire("200.2", undefined, "U2");
    await h.waitInFlight("100.1", "200.2");

    const ambiguous = await h.worker.describeMessageReactions("agent-1", {});
    expect(ambiguous).toMatchObject({
      error: expect.stringContaining("more than one"),
    });

    h.release();
    await tick();
  });
});

describe("slack reply / react tools — turns that outlive their relay", () => {
  it("refuses an id-less reply while a failed turn may still run and another thread is live", async () => {
    const h = gatedHarness();
    await h.start();
    h.fire("100.1");
    await h.waitInFlight("100.1");
    h.fail(0, new Error("ACP connection lost (agent unreachable)"));
    await h.settled(() => h.turnEvents().length === 1);

    h.fire("200.2");
    await h.waitInFlight("200.2");
    h.gw.resetOutbound();

    const refused = await h.worker.reply("agent-1", { text: "late answer" });
    expect(refused).toMatchObject({
      error: expect.stringContaining("more than one"),
    });
    expect(h.records().some((r) => r.kind === "message")).toBe(false);

    const ok = await h.worker.reply("agent-1", {
      text: "late answer",
      threadTs: "100.1",
    });
    expect(ok).toMatchObject({ ok: true });
    expect(h.records().filter((r) => r.kind === "message")[0]).toMatchObject({
      threadTs: "100.1",
    });

    h.release();
    await tick();
  });

  it("resolves an id-less reply to the failed turn once later turns finish — not to the last active thread", async () => {
    const h = gatedHarness();
    await h.start();
    h.fire("100.1");
    await h.waitInFlight("100.1");
    h.fail(0, new Error("ACP connection lost (agent unreachable)"));
    await h.settled(() => h.turnEvents().length === 1);

    h.fire("200.2");
    await h.waitInFlight("200.2");
    h.releaseAt(1);
    await h.settled(() => h.turnEvents().length === 2);
    h.gw.resetOutbound();

    const ok = await h.worker.reply("agent-1", { text: "late answer" });
    expect(ok).toMatchObject({ ok: true });
    const msgs = h.records().filter((r) => r.kind === "message");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ threadTs: "100.1" });
  });

  it("a successfully completed turn does not linger — the next sole live turn resolves", async () => {
    const h = gatedHarness();
    await h.start();
    h.fire("100.1");
    await h.waitInFlight("100.1");
    h.releaseAt(0);
    await h.settled(() => h.turnEvents().length === 1);

    h.fire("200.2");
    await h.waitInFlight("200.2");
    h.gw.resetOutbound();

    const ok = await h.worker.reply("agent-1", { text: "for the live turn" });
    expect(ok).toMatchObject({ ok: true });
    expect(h.records().filter((r) => r.kind === "message")[0]).toMatchObject({
      threadTs: "200.2",
    });

    h.release();
    await tick();
  });

  it("an expired lingering turn refuses an id-less reply and react rather than reuse the last thread", async () => {
    const h = gatedHarness();
    await h.start();
    h.fire("100.1");
    await h.waitInFlight("100.1");
    h.fail(0, new Error("ACP connection lost (agent unreachable)"));
    await h.settled(() => h.turnEvents().length === 1);

    h.fire("200.2");
    await h.waitInFlight("200.2");
    h.releaseAt(1);
    await h.settled(() => h.turnEvents().length === 2);
    h.gw.resetOutbound();

    const later = vi
      .spyOn(Date, "now")
      .mockReturnValue(new Date().getTime() + TURN_LINGER_MS + 1_000);
    try {
      const refused = await h.worker.reply("agent-1", { text: "late answer" });
      expect(refused).toMatchObject({
        error: expect.stringContaining("no active thread"),
      });
      const unreacted = await h.worker.react("agent-1", { emoji: "eyes" });
      expect(unreacted).toMatchObject({
        error: expect.stringContaining("no message to react to"),
      });
      expect(h.records()).toHaveLength(0);
    } finally {
      later.mockRestore();
    }
  });

  it("same-thread candidates resolve an id-less reply but refuse an id-less react", async () => {
    const h = gatedHarness();
    await h.start();
    h.fire("100.1");
    await h.waitInFlight("100.1");
    h.fail(0, new Error("ACP connection lost (agent unreachable)"));
    await h.settled(() => h.turnEvents().length === 1);

    h.fire("100.2", "100.1");
    await h.settled(() => h.calls() === 2);
    h.gw.resetOutbound();

    const ok = await h.worker.reply("agent-1", { text: "same thread" });
    expect(ok).toMatchObject({ ok: true });
    expect(h.records().filter((r) => r.kind === "message")[0]).toMatchObject({
      threadTs: "100.1",
    });

    const refused = await h.worker.react("agent-1", { emoji: "eyes" });
    expect(refused).toMatchObject({
      error: expect.stringContaining("more than one"),
    });

    h.release();
    await tick();
  });

  it("a resume that fails mid-turn keeps its turn resolvable while the harness may still run", async () => {
    const started = new Set<string>();
    const gates: Array<() => void> = [];
    const sendPrompt: SendPromptFn = async (_prompt, opts) => {
      if ("resumeSessionId" in opts) {
        throw new AcpTurnAbandonedError(
          "connection-lost",
          "ACP connection lost (agent unreachable)",
        );
      }
      const meta = opts as { platformMeta?: { threadTs?: string } };
      const thread = meta.platformMeta?.threadTs ?? "unknown";
      started.add(thread);
      if (thread === slackThreadKey("C1", "200.2")) {
        await new Promise<void>((resolve) => gates.push(resolve));
      }
      return "answer";
    };
    const h = harness({
      sendPrompt,
      listSessions: async () => [
        { sessionId: "s-1", platform: { threadTs: "100.1" } },
      ],
    });
    await h.start();
    await h.gw.fireMention({
      user: "U1",
      channel: "C1",
      ts: "100.1",
      text: "resumed turn",
      teamId: "T-e2e",
    });
    await tick();
    expect(h.turnEvents()[0]!.outcome).toBe("failure");
    expect(h.turnEvents()[0]!.reason).toBe("relay-lost");

    void h.gw.fireMention({
      user: "U1",
      channel: "C1",
      ts: "200.2",
      text: "new thread",
      teamId: "T-e2e",
    });
    const thread2 = slackThreadKey("C1", "200.2");
    for (let i = 0; i < 200 && !started.has(thread2); i++) await tick();
    h.gw.resetOutbound();

    const refused = await h.worker.reply("agent-1", { text: "late" });
    expect(refused).toMatchObject({
      error: expect.stringContaining("more than one"),
    });

    for (const g of gates) g();
    await tick();
  });

  /**
   * TEST_SCENARIO: a thread's session is minted on whichever turn reaches it
   * first, and nothing in a store guards the key. An addressed mention and a
   * read-along message land in that thread through two different queues, so
   * only the per-(Agent, session key) lock keeps them from minting a session
   * each — which would split one thread across two conversations.
   */
  it("a mention and a read-along message in one thread mint one session — the second resumes it", async () => {
    const sessions: Array<{
      sessionId: string;
      platform: { threadTs?: string };
    }> = [];
    const resumed: string[] = [];
    const gates: Array<() => void> = [];
    const sendPrompt: SendPromptFn = async (_p, opts) => {
      if ("resumeSessionId" in opts) {
        resumed.push(opts.resumeSessionId);
      } else {
        const meta = opts as { platformMeta?: { threadTs?: string } };
        sessions.push({
          sessionId: `s-${sessions.length + 1}`,
          platform: { threadTs: meta.platformMeta?.threadTs },
        });
      }
      await new Promise<void>((r) => gates.push(r));
      return "answer";
    };
    const h = harness({
      sendPrompt,
      listSessions: async () => sessions,
      ambient: true,
    });
    await h.start();
    void h.gw.fireMention({
      user: "U1",
      channel: "C1",
      ts: "100.2",
      threadTs: "100.1",
      text: "first",
      teamId: "T-e2e",
    });
    void h.gw.fireMessage({
      user: "U2",
      channel: "C1",
      ts: "100.3",
      threadTs: "100.1",
      text: "second",
      teamId: "T-e2e",
    });
    for (let i = 0; i < 200 && gates.length === 0; i++) await tick();
    for (let i = 0; i < 20; i++) await tick();
    expect(gates).toHaveLength(1);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.platform.threadTs).toBe(slackThreadKey("C1", "100.1"));

    gates[0]!();
    for (let i = 0; i < 200 && gates.length < 2; i++) await tick();
    gates[1]!();
    await tick();

    expect(sessions).toHaveLength(1);
    expect(resumed).toEqual(["s-1"]);
  });

  it("an id-less reply resolved from a turn posts into that turn's channel, not the newly bound one", async () => {
    let bound = "C1";
    const gates: Array<() => void> = [];
    const h = harness({
      sendPrompt: async () => {
        await new Promise<void>((resolve) => gates.push(resolve));
        return "answer";
      },
      boundChannel: () => bound,
    });
    h.gw.setChannels([{ id: "C1", name: "general", botIsMember: true }]);
    await h.start();
    void h.gw.fireMention({
      user: "U1",
      channel: "C1",
      ts: "100.1",
      text: "question",
      teamId: "T-e2e",
    });
    for (let i = 0; i < 200 && gates.length === 0; i++) await tick();
    expect(gates.length).toBe(1);

    bound = "C2";
    h.gw.resetOutbound();
    const ok = await h.worker.reply("agent-1", { text: "for C1's thread" });
    expect(ok).toMatchObject({ ok: true });
    expect(h.records().filter((r) => r.kind === "message")[0]).toMatchObject({
      channel: "C1",
      threadTs: "100.1",
    });

    h.gw.resetOutbound();
    const okExplicit = await h.worker.reply("agent-1", {
      text: "explicit id",
      threadTs: "100.1",
    });
    expect(okExplicit).toMatchObject({ ok: true });
    expect(h.records().filter((r) => r.kind === "message")[0]).toMatchObject({
      channel: "C1",
      threadTs: "100.1",
    });

    for (const g of gates) g();
    await tick();
  });

  it("describeMessageReactions inspects the turn's channel, not the newly bound one", async () => {
    let bound = "C1";
    const gates: Array<() => void> = [];
    const h = harness({
      sendPrompt: async () => {
        await new Promise<void>((resolve) => gates.push(resolve));
        return "answer";
      },
      boundChannel: () => bound,
    });
    h.gw.setChannels([{ id: "C1", name: "general", botIsMember: true }]);
    h.gw.setMessageReactions("C1", "100.1", [
      { name: "eyes", count: 1, users: ["U2"] },
    ]);
    await h.start();
    void h.gw.fireMention({
      user: "U1",
      channel: "C1",
      ts: "100.1",
      text: "question",
      teamId: "T-e2e",
    });
    for (let i = 0; i < 200 && gates.length === 0; i++) await tick();
    expect(gates.length).toBe(1);

    bound = "C2";
    expect(await h.worker.describeMessageReactions("agent-1", {})).toEqual({
      reactions: [{ name: "eyes", count: 1, users: ["U2"] }],
      conversationId: "C1",
      messageTs: "100.1",
    });

    expect(
      await h.worker.describeMessageReactions("agent-1", {
        messageTs: "100.1",
      }),
    ).toMatchObject({ conversationId: "C1" });

    for (const g of gates) g();
    await tick();
  });
});

describe("slack turn — contract framing and attendance", () => {
  function recordingAttendance() {
    const calls: string[] = [];
    let open = 0;
    return {
      calls,
      isOpen: () => open > 0,
      attendance: {
        openChannelTurn(agentId: string) {
          calls.push(`open:${agentId}`);
          open++;
          let released = false;
          return () => {
            if (released) return;
            released = true;
            calls.push(`release:${agentId}`);
            open--;
          };
        },
        releaseAddressed: async () => {},
      } satisfies ChannelTurnAttendance,
    };
  }

  it("tells the agent what a refusal is, and that the conversation cannot approve it", async () => {
    let prompt = "";
    const h = harness({
      sendPrompt: async (p) => {
        prompt = typeof p === "string" ? p : JSON.stringify(p);
        return "ok";
      },
    });
    await h.mention();
    await tick();

    expect(prompt).toContain("<network-access>");
    expect(prompt).toContain("cannot be approved from this conversation");
    expect(prompt).toContain("only your owner can allow a host, in DAM");
    expect(prompt).toContain("don't retry the same host in a loop");
    expect(prompt).toContain("<permission-check>");
    expect(prompt).toContain("every tool but the platform's own");
    expect(prompt).toContain(
      "the agent's tool approval, which only the agent's owner changes",
    );
  });

  it("scopes the reply contract to the message it arrives with", async () => {
    let prompt = "";
    const h = harness({
      sendPrompt: async (p) => {
        prompt = typeof p === "string" ? p : JSON.stringify(p);
        return "ok";
      },
    });
    await h.mention();
    await tick();

    expect(prompt).toContain(
      "apply to the message they arrive with, not to this conversation",
    );
    expect(prompt).toContain("a later message carries its own");
    expect(prompt).toContain("didn't come from Slack");
    expect(prompt).toContain("post to Slack for it only if you're asked to");
  });

  it("bans raw ids in a reply and keeps the answer in the thread", async () => {
    let prompt = "";
    const h = harness({
      sendPrompt: async (p) => {
        prompt = typeof p === "string" ? p : JSON.stringify(p);
        return "ok";
      },
    });
    await h.mention();
    await tick();

    expect(prompt).toContain("never write the bare id as visible text");
    expect(prompt).toContain("<@U024BE7LH>");
    expect(prompt).not.toContain(
      "thread is old enough that people watching the channel",
    );
  });

  it("names the bot's own Slack id, so a tag of it reads as self", async () => {
    let prompt = "";
    const h = harness({
      sendPrompt: async (p) => {
        prompt = typeof p === "string" ? p : JSON.stringify(p);
        return "ok";
      },
    });
    h.gw.setBotUserId("U-BOT");
    await h.mention({ text: "<@U-BOT> say hi" });
    await tick();

    expect(prompt).toContain(
      'the bot "DAM" (mentioned as @dam, Slack user id U-BOT)',
    );
    expect(prompt).toContain("by tagging the bot (U-BOT in the text)");
    expect(prompt).toContain("the name your posts are signed with");
    expect(prompt).toContain("People address you two ways");
    expect(prompt).not.toContain('by typing "dam" with no tag');
    expect(prompt).toContain("only a tag reaches you");
    expect(prompt).toContain(
      "a post from it is yours only if the conversation history marks that " +
        'line "you (this agent)"',
    );
    expect(prompt).toContain("<addressed-to-you>");
    expect(prompt).toContain("You were @-mentioned");
    expect(prompt).toContain("the mention of U-BOT in it is you");
    expect(prompt).not.toContain("<reading-along>");
  });

  /**
   * TEST_SCENARIO: The api-server publishes this name in every footer, so it is
   * the name people type. A workspace persona may go by another, so leaving the
   * agent to infer "the name you know yourself by" misses the published one.
   */
  it("delivers the name the agent's posts are signed with, and makes it the authorship test", async () => {
    let prompt = "";
    const h = harness({
      agentName: "Buginator",
      sendPrompt: async (p) => {
        prompt = typeof p === "string" ? p : JSON.stringify(p);
        return "ok";
      },
    });
    h.gw.setBotUserId("U-BOT");
    await h.mention({ text: "Buginator can you look at this" });
    await tick();

    expect(prompt).toContain(
      'by the name your posts here are signed with, "Buginator"',
    );
    expect(prompt).toContain("any other name you know yourself by");
    expect(prompt).toContain(
      'yours only if the conversation history marks that line "you (this agent)"',
    );
    expect(prompt).not.toContain("agent-1");
  });

  it("omits the signed name rather than leaking the instance id when it can't be resolved", async () => {
    let prompt = "";
    const h = harness({
      sendPrompt: async (p) => {
        prompt = typeof p === "string" ? p : JSON.stringify(p);
        return "ok";
      },
    });
    await h.mention();
    await tick();

    expect(prompt).toContain(
      "the name your posts are signed with, the one you know yourself by",
    );
    expect(prompt).toContain(
      'the conversation history marks that line "you (this agent)"',
    );
    expect(prompt).not.toContain("agent-1");
  });

  it("still frames the turn as addressed when Slack won't say who the bot is", async () => {
    let prompt = "";
    const h = harness({
      sendPrompt: async (p) => {
        prompt = typeof p === "string" ? p : JSON.stringify(p);
        return "ok";
      },
    });
    h.gw.setBotUserId(null);
    await h.mention();
    await tick();

    expect(prompt).toContain('the bot "DAM" (mentioned as @dam).');
    expect(prompt).toContain("<addressed-to-you>");
    expect(prompt).toContain(
      "You were @-mentioned: this message is addressed to you.",
    );
    expect(prompt).not.toContain("Slack user id");
  });

  it("warns when an addressed turn ends without a reply or a reaction", async () => {
    const lines: string[] = [];
    configureLogger({ level: "warn", write: (line) => lines.push(line) });

    const h = harness({ sendPrompt: async () => "prose, never delivered" });
    await h.mention();
    await tick();

    const unanswered = lines
      .map((l) => JSON.parse(l))
      .filter((r) => String(r.msg).startsWith("slack.turn.unanswered"));
    configureLogger({ level: "info" });
    expect(unanswered).toHaveLength(1);
    expect(unanswered[0]).toMatchObject({
      agentId: "agent-1",
      channelId: "C1",
      threadTs: "1.1",
    });
  });

  it("stays quiet when the agent answers the turn", async () => {
    const lines: string[] = [];
    configureLogger({ level: "warn", write: (line) => lines.push(line) });

    const h = harness({
      sendPrompt: async () => {
        await h.worker.reply("agent-1", { text: "answered" });
        return "ok";
      },
    });
    await h.mention();
    await tick();
    configureLogger({ level: "info" });

    expect(
      lines.filter((l) => l.includes("slack.turn.unanswered")),
    ).toHaveLength(0);
  });

  /**
   * TEST_SCENARIO: the silence bug itself. The turn ends cleanly, the agent
   * wrote its answer as plain text, and nothing reached Slack. The worker
   * resumes the session with the undelivered notice, and the answer the
   * person was waiting for lands in the thread on that second pass.
   */
  it("nudges a completed turn that posted nothing, and the late reply lands", async () => {
    let turns = 0;
    const h: ReturnType<typeof harness> = harness({
      sendPrompt: async (prompt, opts) => {
        opts.onSession?.("sess-1");
        turns += 1;
        if (String(prompt).includes("<turn-undelivered>")) {
          await h.worker.reply("agent-1", { text: "the late answer" });
          return "posted";
        }
        return "prose, never delivered";
      },
    });
    await h.mention();
    await tick();

    expect(turns).toBe(2);
    const msgs = h.records().filter((r) => r.kind === "message");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ text: signed("the late answer") });
  });

  /**
   * TEST_SCENARIO: the nudge must not talk about itself. A person who never
   * saw a failure should read the late post as the answer, so the notice
   * tells the agent to drop the apology and names no_reply_needed as the way
   * out for a turn that truly needed no answer.
   */
  it("tells the nudged agent not to mention the notice, and how to stay silent", async () => {
    const seen: string[] = [];
    const h = harness({
      sendPrompt: async (prompt, opts) => {
        opts.onSession?.("sess-1");
        seen.push(String(prompt));
        return "prose, never delivered";
      },
    });
    await h.mention();
    await tick();

    const nudge = seen.find((p) => p.includes("<turn-undelivered>"));
    expect(nudge).toBeDefined();
    expect(nudge).toContain("do not apologise for the delay");
    expect(nudge).toContain("no_reply_needed");
  });

  /**
   * TEST_SCENARIO: the same notice serves two very different situations. A
   * turn whose relay was abandoned already posted failure copy into the
   * thread, so the person did see something go wrong — telling that agent
   * not to acknowledge the delay would have it answer as though nothing had
   * happened, contradicting what stands on screen above its own post. A
   * cleanly-ended turn posted no such copy, so there the silence really is
   * total and the apology really is noise.
   */
  it("matches the notice to whether the person was shown a failure", () => {
    const quiet = undeliveredNudge("1.1", { sawFailure: false });
    expect(quiet).toContain("never saw an answer");
    expect(quiet).toContain("do not apologise for the delay");

    const afterFailure = undeliveredNudge("1.1", { sawFailure: true });
    expect(afterFailure).toContain("already told the turn had gone wrong");
    expect(afterFailure).not.toContain("do not apologise for the delay");
    expect(afterFailure).toContain("no_reply_needed");
  });

  /**
   * TEST_SCENARIO: the failure notice is only true when failure copy was
   * actually posted, and an interrupted turn that managed a partial post is
   * exactly where those two come apart: the relay stays quiet because the
   * thread already carries the agent's own message, while the verdict still
   * counts the turn undelivered because a partial is not an answer. Telling
   * that agent the person was shown an error would have it write around a
   * message nobody ever saw.
   */
  it("does not claim failure copy the person was never shown", async () => {
    vi.useFakeTimers();
    try {
      const seen: string[] = [];
      const h: ReturnType<typeof harness> = harness({
        sendPrompt: async (prompt, opts) => {
          opts.onSession?.("sess-1");
          seen.push(String(prompt));
          if (String(prompt).includes("<turn-undelivered>")) return "posted";
          await h.worker.reply("agent-1", { text: "half an answer" });
          throw new AcpTurnAbandonedError(
            "connection-lost",
            "ACP connection lost (agent unreachable)",
          );
        },
        turnStatus: async () => "interrupted" as const,
      });
      await h.mention();
      await vi.advanceTimersByTimeAsync(3 * 60_000);

      const nudge = seen.find((p) => p.includes("<turn-undelivered>"));
      expect(nudge).toBeDefined();
      expect(nudge).not.toContain("already told the turn had gone wrong");

      const msgs = h.records().filter((r) => r.kind === "message");
      expect(msgs).toHaveLength(1);
      expect(msgs[0]).toMatchObject({ text: signed("half an answer") });
    } finally {
      vi.useRealTimers();
    }
  });

  describe("an interruption caused by running out of memory", () => {
    function restartReads(...states: PodRestartState[]) {
      let read = 0;
      return async () => states[Math.min(read++, states.length - 1)]!;
    }

    async function nudgeAfterLostRelay(
      readPodRestarts: SlackWorkerDeps["readPodRestarts"],
    ): Promise<string | undefined> {
      vi.useFakeTimers();
      try {
        const seen: string[] = [];
        const h = harness({
          sendPrompt: async (prompt, opts) => {
            opts.onSession?.("sess-1");
            seen.push(String(prompt));
            if (String(prompt).includes("<turn-undelivered>")) return "posted";
            throw new AcpTurnAbandonedError(
              "connection-lost",
              "ACP connection lost (agent unreachable)",
            );
          },
          turnStatus: async () => "interrupted" as const,
          readPodRestarts,
        });
        await h.mention();
        await vi.advanceTimersByTimeAsync(3 * 60_000);
        return seen.find((p) => p.includes("<turn-undelivered>"));
      } finally {
        vi.useRealTimers();
      }
    }

    /**
     * TEST_SCENARIO: the harness died because the agent ran past its memory
     * limit, and the pod restarted while the turn was being watched. The
     * nudge must name that cause, so the agent can tell the person why the
     * answer was lost and point them at their memory budget. Without it the
     * agent only knows the turn failed, and the one fix that helps is never
     * suggested.
     */
    it("tells the agent the turn was cut short by running out of memory", async () => {
      const nudge = await nudgeAfterLostRelay(
        restartReads(
          { restarts: 0, reason: undefined },
          { restarts: 1, reason: "OutOfMemory" },
        ),
      );
      expect(nudge).toContain("ran out of memory");
      expect(nudge).toContain("memory budget");
    });

    /**
     * TEST_SCENARIO: a restart for another cause is not a memory problem,
     * and the person cannot fix it with more memory. The nudge stays the
     * plain one.
     */
    it("says nothing about memory when the restart had another cause", async () => {
      const nudge = await nudgeAfterLostRelay(
        restartReads(
          { restarts: 0, reason: undefined },
          { restarts: 1, reason: "ContainerTerminated" },
        ),
      );
      expect(nudge).toBeDefined();
      expect(nudge).not.toContain("memory");
    });

    /**
     * TEST_SCENARIO: the Agent status keeps the cause of its latest restart
     * after the pod is ready again, so an out-of-memory restart from before
     * this turn is still there when the nudge fires. Only a restart counted
     * after the turn started belongs to this turn; an old one must not be
     * blamed for a relay that was lost for another reason.
     */
    it("does not blame an out-of-memory restart from before the turn", async () => {
      const nudge = await nudgeAfterLostRelay(
        restartReads({ restarts: 2, reason: "OutOfMemory" }),
      );
      expect(nudge).toBeDefined();
      expect(nudge).not.toContain("memory");
    });

    /**
     * TEST_SCENARIO: a restart count that cannot be read gives no evidence
     * of a cause, so the nudge falls back to the plain one rather than
     * failing the recovery.
     */
    it("falls back to the plain nudge when the restart count cannot be read", async () => {
      const nudge = await nudgeAfterLostRelay(async () => {
        throw new Error("cache unavailable");
      });
      expect(nudge).toBeDefined();
      expect(nudge).not.toContain("memory");
    });

    /**
     * TEST_SCENARIO: the person must hear the cause, so the memory notice
     * drops the instruction to answer without mentioning the notice — the
     * two would contradict each other.
     */
    it("lets the agent explain the cause instead of hiding the notice", () => {
      const nudge = undeliveredNudge("1.1", {
        sawFailure: false,
        outOfMemory: true,
      });
      expect(nudge).toContain("ran out of memory");
      expect(nudge).not.toContain("do not mention this notice");
      expect(nudge).toContain("no_reply_needed");
    });
  });

  /**
   * TEST_SCENARIO: the nudge is single-shot. An agent that stays silent
   * through the nudge must not be nudged for the nudge, which would loop a
   * quiet turn forever and keep the pod awake.
   */
  it("nudges once and gives up when the agent stays silent through it", async () => {
    let turns = 0;
    const h = harness({
      sendPrompt: async (_prompt, opts) => {
        opts.onSession?.("sess-1");
        turns += 1;
        return "still nothing";
      },
    });
    await h.mention();
    await tick();

    expect(turns).toBe(2);
    expect(h.records().some((r) => r.kind === "message")).toBe(false);
  });

  /**
   * TEST_SCENARIO: a turn that answered is already delivered, so resuming it
   * with the notice would make the agent post a second time.
   */
  it("never nudges a turn that already replied", async () => {
    let turns = 0;
    const h: ReturnType<typeof harness> = harness({
      sendPrompt: async (_prompt, opts) => {
        opts.onSession?.("sess-1");
        turns += 1;
        await h.worker.reply("agent-1", { text: "answered" });
        return "ok";
      },
    });
    await h.mention();
    await tick();

    expect(turns).toBe(1);
  });

  /**
   * TEST_SCENARIO: a reply posts its text before Slack shares its file, so an
   * upload the workspace refuses leaves the answer sitting in the thread. The
   * turn is disposed of, and nudging it would post that same answer a second
   * time.
   */
  it("never nudges a reply whose attachment upload failed", async () => {
    let turns = 0;
    const h: ReturnType<typeof harness> = harness({
      sendPrompt: async (_prompt, opts) => {
        opts.onSession?.("sess-1");
        turns += 1;
        await h.worker.reply("agent-1", {
          text: "answered",
          attachment: { filename: "report.md", data: Buffer.from("x") },
        });
        return "ok";
      },
    });
    h.gw.shareFile = async () => {
      throw new Error("upload_error");
    };
    await h.mention();
    await tick();

    expect(turns).toBe(1);
    const msgs = h.records().filter((r) => r.kind === "message");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ text: signed("answered") });
  });

  /**
   * TEST_SCENARIO: no_reply_needed is the contract's own sanctioned way to end a
   * turn, so it must not read as the silence bug. It only can if the tool
   * reaches the worker — as a pure MCP no-op it left a decline and a failure
   * byte-identical.
   */
  it("does not warn when the agent deliberately declines the turn", async () => {
    const lines: string[] = [];
    configureLogger({ level: "info", write: (line) => lines.push(line) });

    const h = harness({
      sendPrompt: async () => {
        await h.worker.declineTurn("agent-1", "1.1");
        return "ok";
      },
    });
    await h.mention();
    await tick();
    configureLogger({ level: "info" });

    const msgs = lines.map((l) => String(JSON.parse(l).msg));
    expect(msgs.some((m) => m.startsWith("slack.turn.unanswered"))).toBe(false);
    expect(msgs.some((m) => m.startsWith("slack.turn.declined"))).toBe(true);
  });

  /**
   * TEST_SCENARIO: an agent may answer with a top-level post rather than a
   * threaded reply. That reaches the channel, so the turn was answered.
   */
  it("stays quiet when the agent answers with a top-level post", async () => {
    const lines: string[] = [];
    configureLogger({ level: "warn", write: (line) => lines.push(line) });

    const h = harness({
      sendPrompt: async () => {
        await h.worker.postMessage("agent-1", "answered up top");
        return "ok";
      },
    });
    await h.mention();
    await tick();
    configureLogger({ level: "info" });

    expect(
      lines.filter((l) => l.includes("slack.turn.unanswered")),
    ).toHaveLength(0);
  });

  it("marks the agent channel-driven for the turn and releases it after", async () => {
    const rec = recordingAttendance();
    let openDuringTurn = false;
    const h = harness({
      attendance: rec.attendance,
      sendPrompt: async () => {
        openDuringTurn = rec.isOpen();
        return "ok";
      },
    });
    await h.mention();
    await tick();

    expect(openDuringTurn).toBe(true);
    expect(rec.calls).toEqual(["open:agent-1", "release:agent-1"]);
    expect(rec.isOpen()).toBe(false);
  });

  it("releases the marker when the turn fails to wake the agent", async () => {
    const rec = recordingAttendance();
    const h = harness({
      attendance: rec.attendance,
      wakePatienceMs: 0,
      ensureReady: async () => {
        throw new AgentWakeTimeoutError({
          agentId: "agent-1",
          timeoutMs: 120_000,
          durationMs: 120_100,
          failure: { kind: "agent-not-ready" },
        });
      },
    });
    await h.mention();
    await tick();

    expect(rec.isOpen()).toBe(false);
    expect(rec.calls).toContain("release:agent-1");
  });
});

describe("slack turn — session title", () => {
  /**
   * TEST_SCENARIO: The reported bug. A Slack session took its title from its
   * first prompt, which opens with the platform's instructions, so every
   * Slack session had the same title. A mention that starts a session names
   * the person's message, without the mention, as the session's title.
   */
  it("names the person's message as the title of the session it starts", async () => {
    const metas: unknown[] = [];
    const h = harness({
      sendPrompt: async (_prompt, opts) => {
        metas.push("platformMeta" in opts ? opts.platformMeta : undefined);
        return "ok";
      },
    });

    await h.mention({ text: "<@UBOT> who owns you?" });
    await tick();

    expect(metas).toEqual([
      expect.objectContaining({
        type: "channel_slack",
        title: "who owns you?",
      }),
    ]);
  });
});
