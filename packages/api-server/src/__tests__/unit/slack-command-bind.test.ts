import { createInspectableTtlStore } from "../helpers/ttl-store.js";
import { describe, it, expect } from "vitest";
import type { SlackOAuthPending } from "../../modules/channels/infrastructure/slack.js";
import { configureLogger } from "../../core/logger.js";
import { EventType } from "../../events.js";
import {
  SLACK_HARNESS_OWNER as OWNER,
  slackWorkerHarness,
} from "../helpers/slack-worker.js";

configureLogger({ level: "error", write: () => {} });

type Binding = {
  instanceName: string;
  owner: string;
} | null;

function harness(opts: {
  binding: Binding;
  linkedSub?: string | null;
  agentOwner?: string | null;
  botAbsent?: boolean;
}) {
  const { store: pending, map: pendingMap } =
    createInspectableTtlStore<SlackOAuthPending>();
  const unbindCalls: string[] = [];
  const { gw, events, worker } = slackWorkerHarness({
    agentNames: {},
    linkedSub: opts.linkedSub ?? undefined,
    pendingOAuthFlows: pending,
    unbindSlackChannel: async (_agentId, ch) => {
      unbindCalls.push(ch);
    },
    deps: {
      getInstanceOwner: async () => opts.agentOwner ?? OWNER,
      channelRegistry: {
        resolveSlackBindings: async () =>
          opts.binding
            ? [
                {
                  instanceName: opts.binding.instanceName,
                  owner: opts.binding.owner,
                  ambient: false,
                  isDefault: true,
                },
              ]
            : [],
      } as never,
    },
  });

  for (const teamId of ["", "T-ORIGINAL", "T-SECOND"])
    gw.setChannels(
      ["C-1", "C-8", "C-9"].map((id) => ({
        id,
        name: id.toLowerCase(),
        botIsMember: opts.botAbsent !== true,
      })),
      teamId,
    );

  return {
    gw,
    events,
    pending,
    pendingMap,
    unbindCalls,
    async command(
      text: string,
      userId = "U-1",
      channelId = "C-1",
      teamId?: string,
    ) {
      await worker.connect();
      return gw.fireCommand({ text, userId, channelId, teamId });
    },
  };
}

const bound: Binding = {
  instanceName: "agent-1",
  owner: OWNER,
};

describe("slack /bind command", () => {
  it("on an unbound channel acks a connect link and stores a bind-intent pending flow", async () => {
    const h = harness({ binding: null });
    const ack = await h.command("bind", "U-7", "C-9");
    expect(ack).toContain("Connect an agent");
    const entries = [...h.pendingMap.values()];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      intent: "bind",
      channelId: "C-9",
      slackUserId: "U-7",
    });
  });

  /**
   * TEST_SCENARIO: a channel already serving an agent still offers a connect
   * link — a second agent joins it rather than replacing the first.
   */
  it("on an already-connected channel still acks a link, naming who is there", async () => {
    const h = harness({ binding: bound });
    const ack = await h.command("bind");
    expect(ack).toContain("Connect an agent");
    expect(ack).toContain("Already connected here");
    expect(ack).toContain("joins them rather than replacing them");
    expect(h.pendingMap.size).toBe(1);
  });

  /**
   * TEST_SCENARIO: an agent bound to a channel the app is not in could
   * neither hear a mention nor post there, so the command says to invite the
   * app first and mints no link (#7610).
   */
  it("in a channel the app is not in asks to invite it and mints no link", async () => {
    const h = harness({ binding: null, botAbsent: true });
    const ack = await h.command("bind", "U-7", "C-9");
    expect(ack).toContain("I'm not in this channel yet");
    expect(ack).toContain("/invite");
    expect(ack).not.toContain("Connect an agent");
    expect(h.pendingMap.size).toBe(0);
  });

  /**
   * TEST_SCENARIO: the flow is minted under the team id Slack puts on the
   * command — the value the bind later writes — so a binding always names the
   * workspace it was made in.
   */
  it("mints the flow under the command's workspace", async () => {
    const h = harness({ binding: null });

    await h.command("bind", "U-7", "C-9", "T-ORIGINAL");
    await h.command("bind", "U-7", "C-8", "T-SECOND");

    const flows = [...h.pendingMap.values()];
    expect(flows).toHaveLength(2);
    expect(flows.find((f) => f.channelId === "C-9")?.teamId).toBe("T-ORIGINAL");
    expect(flows.find((f) => f.channelId === "C-8")?.teamId).toBe("T-SECOND");
  });
});

describe("slack /unbind command", () => {
  it("refuses an unlinked invoker and leaves the binding", async () => {
    const h = harness({ binding: bound, linkedSub: null });
    const ack = await h.command("unbind");
    expect(ack).toContain("Link your account");
    expect(h.unbindCalls).toEqual([]);
  });

  it("refuses a linked user who is neither binder nor agent owner", async () => {
    const h = harness({
      binding: bound,
      linkedSub: "kc|stranger",
      agentOwner: "kc|other",
    });
    const ack = await h.command("unbind");
    expect(ack).toContain("Only the person");
    expect(h.unbindCalls).toEqual([]);
  });

  it("lets the binder unbind: deletes the binding and emits SlackDisconnected", async () => {
    const h = harness({ binding: bound, linkedSub: OWNER });
    const ack = await h.command("unbind", "U-1", "C-1");
    expect(ack).toContain("disconnected");
    expect(h.unbindCalls).toEqual(["C-1"]);
    expect(h.events.some((e) => e.type === EventType.SlackDisconnected)).toBe(
      true,
    );
  });

  it("lets the agent owner unbind even when they aren't the binder", async () => {
    const h = harness({
      binding: { instanceName: "agent-1", owner: "kc|binder" },
      linkedSub: "kc|owner-2",
      agentOwner: "kc|owner-2",
    });
    const ack = await h.command("unbind");
    expect(ack).toContain("disconnected");
    expect(h.unbindCalls).toEqual(["C-1"]);
  });

  it("says nothing is connected when the channel is unbound", async () => {
    const h = harness({ binding: null, linkedSub: OWNER });
    const ack = await h.command("unbind");
    expect(ack).toContain("isn't connected");
    expect(h.unbindCalls).toEqual([]);
  });
});
