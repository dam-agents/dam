// TEST_OVERVIEW: With the chat:write.customize scope, an agent's Slack posts carry the agent's name as username and its avatar as icon_url, so a channel with several agents shows who said what. Without the scope, or when the granted set is unknown, posts go out under the app's own identity and open with an emoji and the agent's name in bold instead. The emoji, which also opens the Agent Footer in both cases, is the custom emoji the connection names for the agent's character, and the robot face when the connection names none. The icon is the agent's chosen character, or the one the removal of custom avatars leaves it: the character picked from the agent's owner and name. Slack fetches the icon from the public internet, so each character is a PNG committed in this public repository, and the icon_url names it there: no image host and no key are needed.
import { readFile, writeFile } from "node:fs/promises";
import { describe, it, expect, vi } from "vitest";
import sharp from "sharp";
import {
  AVATAR_CHARACTERS,
  avatarCharacter,
  avatarSvg,
} from "api-server-api/avatar/svg";
import type { AgentsService } from "api-server-api";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import { configureLogger } from "../../core/logger.js";
import type { AcpClient } from "../../core/acp-client.js";
import { createSlackWorker } from "../../modules/channels/infrastructure/slack.js";
import { createFakeSlackGateway } from "../../modules/channels/infrastructure/fake-slack-gateway.js";
import { agentIconUrl } from "../../modules/channels/infrastructure/agent-avatar-icons.js";
import { stubTurnAttendance } from "../helpers/turn-attendance.js";
import { stubWorkspaceFiles } from "../helpers/workspace-files.js";
import { noArtifacts } from "../helpers/artifact-links.js";

const OWNER = "kc|owner-1";
const BOUND = "C-BOUND";
configureLogger({ level: "error", write: () => {} });

function harness(
  scopes: string[] | null,
  avatar?: string,
  customEmoji?: string[],
) {
  const gw = createFakeSlackGateway();
  gw.setChannels([{ id: BOUND, name: "agent-home", botIsMember: true }]);
  gw.setGrantedScopes(scopes);
  const agents = {
    get: async () => ({ name: "Scout", spec: { avatar } }),
  } as unknown as AgentsService;
  const worker = createSlackWorker({
    makeAcpClient: () => ({}) as AcpClient,
    createGateway: () => gw,
    agents: () => agents,
    identityLinks: { resolve: async () => null } as never,
    oauthConfig: { authUrl: "http://kc", clientId: "c" } as never,
    pendingOAuthFlows: createMemoryTtlStore(600_000),
    getInstanceOwner: async () => OWNER,
    ownerDisplayName: async () => null,
    channelRegistry: {
      resolveSlackBindings: async () => [],
      resolveSlackChannelsByInstance: async () => [
        { id: BOUND, teamId: "", customEmoji },
      ],
    },
    unbindSlackChannel: async () => {},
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
    listWorkspaces: async () => [],
    emit: () => {},
    settleMs: 0,
    wakeWait: {},
  });
  return {
    gw,
    async post() {
      await worker.connect();
      expect(await worker.postMessage("agent-1", "hello")).toMatchObject({
        ok: true,
      });
      const [message] = gw.readOutbound();
      return message;
    },
    async reply() {
      await worker.connect();
      expect(
        await worker.reply("agent-1", { text: "hi", threadTs: "1.1" }),
      ).toMatchObject({ ok: true });
      const [message] = gw.readOutbound();
      return message;
    },
  };
}

describe("slack agent persona", () => {
  // TEST_SCENARIO: The scope is granted and the agent chose no character, so both agent-authored paths name the agent and show the character picked from its owner and name.
  it("posts and replies as the agent when chat:write.customize is granted", async () => {
    const post = await harness(["chat:write", "chat:write.customize"]).post();
    const reply = await harness(["chat:write", "chat:write.customize"]).reply();

    const icon = agentIconUrl(avatarCharacter(undefined, OWNER, "Scout"));
    expect(post).toMatchObject({
      username: "Scout",
      iconUrl: icon,
      text: "hello",
    });
    expect(reply).toMatchObject({ username: "Scout", iconUrl: icon });
  });

  // TEST_SCENARIO: A character the owner chose wins over the one picked from the name, so Slack shows the same character as the UI.
  it("shows the agent's chosen character", async () => {
    const chosen =
      avatarCharacter(undefined, OWNER, "Scout") === "lens" ? "wave" : "lens";

    const post = await harness(["chat:write.customize"], chosen).post();

    expect(post).toMatchObject({ iconUrl: agentIconUrl(chosen) });
  });

  // TEST_SCENARIO: A spec that still carries a custom avatar from before custom avatars were removed shows the character picked from the agent's owner and name, in Slack as in the UI.
  it("falls back to the picked character for a leftover custom avatar", async () => {
    const icon = agentIconUrl(avatarCharacter(undefined, OWNER, "Scout"));
    for (const avatar of ["emoji:🦊", `image:${"a".repeat(64)}`]) {
      const post = await harness(["chat:write.customize"], avatar).post();
      expect(post).toMatchObject({ iconUrl: icon });
    }
  });

  // TEST_SCENARIO: Without the scope Slack may refuse or ignore the override, and with an unknown granted set nothing proves it is allowed, so the post keeps the app's identity.
  it("keeps the app's identity when the scope is withheld or unknown", async () => {
    for (const scopes of [["chat:write"], null]) {
      const message = await harness(scopes).post();
      expect(message).not.toHaveProperty("username");
      expect(message).not.toHaveProperty("iconUrl");
    }
  });

  // TEST_SCENARIO: The connection names custom emoji, so the post opens with the one for the agent's character and the bold name, on both the notification text and the rendered block. The names are listed in the order the emoji set was drawn, not the order of the characters.
  it("signs the post with the custom emoji the connection names for the character", async () => {
    const names = Array.from({ length: 8 }, (_, i) => `team-agent-${i + 1}`);
    const h = harness(["chat:write"], "spark", names);
    const posted = vi.spyOn(h.gw, "postMessage");
    const post = await h.post();
    expect(post).toMatchObject({ text: ":team-agent-5: *Scout*\n\nhello" });
    expect(post).not.toHaveProperty("username");
    expect(posted.mock.calls[0]![0].blocks![0]).toEqual({
      type: "markdown",
      text: ":team-agent-5: **Scout**\n\nhello",
    });

    const reply = await harness(["chat:write"], "compass", names).reply();
    expect(reply).toMatchObject({ text: ":team-agent-1: *Scout*\n\nhi" });
  });

  // TEST_SCENARIO: The footer opens with the same emoji as the agent's avatar and says who sent the post, whether the post signs itself or carries the agent's own name and icon.
  it("foots the post with the agent's avatar emoji and its name", async () => {
    const names = Array.from({ length: 8 }, (_, i) => `team-agent-${i + 1}`);
    for (const scopes of [["chat:write"], ["chat:write.customize"]]) {
      const h = harness(scopes, "spark", names);
      const posted = vi.spyOn(h.gw, "postMessage");
      await h.post();
      expect(posted.mock.calls[0]![0].blocks![1]).toEqual({
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: ":team-agent-5: <http://ui/a/agent-1|Sent by Scout>",
          },
        ],
      });
    }
  });

  // TEST_SCENARIO: The connection names no custom emoji, or the granted set is unknown and the connection names none, so the post opens with the robot face.
  it("signs the post with the robot face when the connection names no emoji", async () => {
    for (const scopes of [["chat:write"], null]) {
      const message = await harness(scopes, "spark").post();
      expect(message).toMatchObject({ text: ":robot_face: *Scout*\n\nhello" });
    }
  });
});

describe("agent icons", () => {
  const PREFIX = "https://raw.githubusercontent.com/dam-agents/dam/main/";
  const repoRoot = new URL("../../../../../", import.meta.url);

  // TEST_SCENARIO: Slack fetches icon_url itself, so each character's URL must name a PNG committed at that path on the main branch of this public repository, and the PNG must still show the character as svg.ts draws it. After a character is redrawn, run the suite with UPDATE_AGENT_ICONS=1 to write its PNG again.
  it("names a committed PNG of each character's drawing", async () => {
    for (const character of AVATAR_CHARACTERS) {
      const url = agentIconUrl(character);
      expect(url.startsWith(PREFIX), url).toBe(true);
      const file = new URL(url.slice(PREFIX.length), repoRoot);
      const drawn = await sharp(Buffer.from(avatarSvg(character)))
        .resize(512, 512, {
          fit: "contain",
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
        .png()
        .toBuffer();
      if (process.env.UPDATE_AGENT_ICONS) await writeFile(file, drawn);
      const [want, have] = await Promise.all(
        [drawn, await readFile(file)].map((png) =>
          sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
        ),
      );
      expect([have!.info.width, have!.info.height]).toEqual([512, 512]);
      let diff = 0;
      for (let i = 0; i < want!.data.length; i++)
        diff += Math.abs(want!.data[i]! - have!.data[i]!);
      expect(
        diff / want!.data.length,
        `${character}.png differs from its drawing`,
      ).toBeLessThan(0.5);
    }
  });
});
