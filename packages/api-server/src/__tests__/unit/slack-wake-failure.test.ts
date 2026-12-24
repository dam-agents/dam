import { createMemoryTtlStore } from "../../core/ttl-store.js";
import { describe, it, expect } from "vitest";
import type { AgentsService } from "api-server-api";
import { createSlackWorker } from "../../modules/channels/infrastructure/slack.js";
import { createFakeSlackGateway } from "../../modules/channels/infrastructure/fake-slack-gateway.js";
import { stubTurnAttendance } from "../helpers/turn-attendance.js";
import {
  noFileStreams,
  stubWorkspaceFiles,
} from "../helpers/workspace-files.js";
import type { AcpClient } from "../../core/acp-client.js";
import type { DomainEvent } from "../../events.js";
import { EventType } from "../../events.js";
import { AgentWakeTimeoutError } from "../../modules/agents/index.js";
import { noArtifacts } from "../helpers/artifact-links.js";

const OWNER = "kc|owner-1";

function wakeError(
  failure: AgentWakeTimeoutError["failure"],
): AgentWakeTimeoutError {
  return new AgentWakeTimeoutError({
    agentId: "agent-1",
    timeoutMs: 120_000,
    durationMs: 120_100,
    failure,
  });
}

function harness(
  ensureReady: AgentsService["ensureReady"],
  patienceMs = 60_000,
  sendPrompt: AcpClient["sendPrompt"] = async () => "the answer",
) {
  const gw = createFakeSlackGateway();
  const events: DomainEvent[] = [];
  const acp: AcpClient = {
    steer: async () => "unsupported" as const,
    listSessions: async () => [],
    sendPrompt,
    triggerSession: () => Promise.reject(new Error("unused")),
    turnStatus: async () => "unknown" as const,
  };
  const agents = {
    ensureReady,
  } as unknown as AgentsService;

  const worker = createSlackWorker({
    isRestricted: async () => false,
    makeAcpClient: () => acp,
    createGateway: () => gw,
    agents: () => agents,
    identityLinks: { resolve: async () => OWNER } as never,
    oauthConfig: { authUrl: "http://kc", clientId: "c" } as never,
    pendingOAuthFlows: createMemoryTtlStore(600_000),
    getInstanceOwner: async () => OWNER,
    ownerDisplayName: async () => null,
    channelRegistry: {
      resolveSlackBindings: async () => [
        {
          instanceName: "agent-1",
          owner: OWNER,
          ambient: false,
          isDefault: true,
        },
      ],
    } as never,
    unbindSlackChannel: async () => {},
    slackOwnerIn: async () => null,
    ownedAgentNames: async () => [],
    setSlackChannelAmbient: async () => {},
    setSlackChannelHistory: async () => {},
    agentsFor: () => ({}) as never,
    ignoredApps: {
      list: async () => [],
      ignore: async () => true,
      unignore: async () => true,
    },
    setSlackDefault: async () => true,
    brand: { name: "DAM", short: "dam" },
    isTermsAccepted: async () => true,
    uiBaseUrl: "http://ui",
    linkArtifacts: noArtifacts,
    attendance: stubTurnAttendance(),
    workspaceFiles: stubWorkspaceFiles(),
    fileStreams: noFileStreams(),
    listWorkspaces: async () => [],
    emit: (e) => events.push(e),
    settleMs: 0,
    wakeWait: { patienceMs, sleep: async () => {} },
  });

  return {
    gw,
    events,
    async mention() {
      await worker.connect();
      await gw.fireMention({
        user: "U1",
        channel: "C1",
        ts: "1.1",
        text: "hi agent",
      });
    },
    texts: () => gw.readOutbound().map((r) => ("text" in r ? r.text : "")),
    turnEvents: () =>
      events.filter((e) => e.type === EventType.ChannelTurnRelayed),
  };
}

describe("slack wake-failure surfacing", () => {
  it("cold wake: posts no notice, clears the working status, and answers", async () => {
    const h = harness(async (_id, opts) => {
      opts?.onWaking?.();
    });
    await h.mention();

    const out = h.gw.readOutbound();
    expect(out.filter((r) => r.kind === "ephemeral")).toHaveLength(0);
    const statuses = out.flatMap((r) =>
      r.kind === "status" ? [r.status] : [],
    );
    expect(statuses.length).toBeGreaterThan(0);
    expect(statuses.at(-1)).toBe("");
    expect((h.turnEvents().at(-1) as { outcome: string }).outcome).toBe(
      "success",
    );
  });

  it("a refused ephemeral names its code and nothing of Slack's text", async () => {
    const h = harness(
      async () => {},
      undefined,
      async (_prompt, opts) => {
        await opts.onImagesDropped?.();
        return "the answer";
      },
    );
    h.gw.postEphemeral = async () => {
      throw Object.assign(new Error("An API error occurred: provider-marker"), {
        data: { error: "channel_not_found" },
      });
    };
    const written: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    try {
      await h.mention();
    } finally {
      process.stderr.write = write;
    }

    const log = written.join("");
    expect(log).toContain("[slack] postEphemeral failed (channel_not_found)");
    expect(log).not.toContain("provider-marker");
  });

  it("hard failure: posts human copy, never the internal error string", async () => {
    const h = harness(async () => {
      throw wakeError({
        kind: "agent-start-failed",
        terminationReason: "ImagePullFailure",
      });
    });
    await h.mention();

    const joined = h.texts().join("\n");
    expect(joined).toContain("its image can't be pulled");
    expect(joined).not.toContain("did not become ready within");
    expect(h.turnEvents()).toHaveLength(1);
    const turn = h.turnEvents()[0] as { outcome: string; reason?: string };
    expect(turn.outcome).toBe("failure");
    expect(turn.reason).toBe("wake-timeout:agent-pod-failed:ImagePullFailure");
  });

  it("transient failure: posts the still-starting note, retries once, answers", async () => {
    let calls = 0;
    const h = harness(async (_id, opts) => {
      calls++;
      opts?.onWaking?.();
      if (calls === 1) throw wakeError({ kind: "agent-not-ready" });
    });
    await h.mention();

    expect(calls).toBe(2);
    const joined = h.texts().join("\n");
    expect(joined).toContain("still starting");
    expect(
      h.gw.readOutbound().filter((r) => r.kind === "ephemeral"),
    ).toHaveLength(0);
    expect((h.turnEvents()[0] as { outcome: string }).outcome).toBe("success");
  });

  it("transient failure past the patience window: gives up with the warming-up copy", async () => {
    let calls = 0;
    const h = harness(async () => {
      calls++;
      throw wakeError({ kind: "agent-not-ready" });
    }, 0);
    await h.mention();

    expect(calls).toBe(1);
    const joined = h.texts().join("\n");
    expect(joined).toContain("still warming up");
    expect((h.turnEvents()[0] as { outcome: string }).outcome).toBe("failure");
  });
});
