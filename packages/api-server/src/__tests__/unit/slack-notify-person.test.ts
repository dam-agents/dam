// TEST_OVERVIEW: The platform's own Slack send to a person: one direct message per linked Slack identity, posted as the app, and nothing for a user with no link, no reachable workspace or no im:write.
import { describe, it, expect } from "vitest";
import { configureLogger } from "../../core/logger.js";
import type { ExternalLink } from "../../modules/channels/services/identity-link-service.js";
import { slackWorkerHarness } from "../helpers/slack-worker.js";

configureLogger({ level: "error", write: () => {} });

async function harness(links: ExternalLink[], workspaces: string[]) {
  const { gw, worker } = slackWorkerHarness({
    deps: {
      identityLinks: {
        resolve: async () => null,
        externalUsersOf: async () => links.map((l) => l.externalUserId),
        externalLinksOf: async () => links,
      } as never,
      getInstanceOwner: async () => null,
      channelRegistry: {
        resolveSlackBindings: async () => [],
        resolveSlackChannelsByInstance: async () => [],
      },
      listWorkspaces: async () => workspaces,
    },
  });
  await worker.connect();
  const dms = () => gw.readOutbound().filter((r) => r.kind === "message");
  return { gw, worker, dms };
}

describe("slack notifyPerson", () => {
  // TEST_SCENARIO: A person linked in two workspaces gets one direct message in each, in the workspace each link recorded.
  it("sends one direct message per linked identity", async () => {
    const h = await harness(
      [
        { externalUserId: "U1", teamId: "T1", source: "oauth" as const },
        { externalUserId: "U2", teamId: "T2", source: "oauth" as const },
      ],
      ["T1", "T2"],
    );
    expect(await h.worker.notifyPerson("kc|a", "storage is full")).toEqual({
      sent: 2,
    });
    expect(h.dms()).toMatchObject([
      { channel: "D-U1", teamId: "T1", text: "storage is full" },
      { channel: "D-U2", teamId: "T2", text: "storage is full" },
    ]);
  });

  /**
   * TEST_SCENARIO: one linked identity cannot be reached, and the failure names
   * the reason in Slack's own sentence beside a code the platform knows. The
   * line the operator reads names the person's id and that code, nothing more.
   */
  it("keeps Slack's text out of a failed notice", async () => {
    const h = await harness(
      [{ externalUserId: "U1", teamId: "T1", source: "oauth" as const }],
      ["T1"],
    );
    h.gw.openDirectMessage = async () => {
      throw Object.assign(new Error("An API error occurred: provider-marker"), {
        data: { error: "cannot_dm_bot" },
      });
    };
    const written: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    let sent: number;
    try {
      sent = (await h.worker.notifyPerson("kc|a", "storage is full")).sent;
    } finally {
      process.stderr.write = write;
    }

    expect(sent).toBe(0);
    expect(written.join("")).toContain(
      "[slack] could not notify U1 (cannot_dm_bot)",
    );
    expect(written.join("")).not.toContain("provider-marker");
  });

  // TEST_SCENARIO: An unlinked user has nobody to message; the call answers zero and posts nothing.
  it("sends nothing to an unlinked user", async () => {
    const h = await harness([], ["T1"]);
    expect(await h.worker.notifyPerson("kc|a", "x")).toEqual({ sent: 0 });
    expect(h.dms()).toHaveLength(0);
  });

  // TEST_SCENARIO: A link made before links recorded their workspace reaches the one active install, and nothing when several are active.
  it("falls back to the only active workspace for a legacy link", async () => {
    const one = await harness(
      [{ externalUserId: "U1", teamId: null, source: "oauth" as const }],
      ["T1"],
    );
    expect(await one.worker.notifyPerson("kc|a", "x")).toEqual({ sent: 1 });
    expect(one.dms()).toMatchObject([{ teamId: "T1" }]);

    const two = await harness(
      [{ externalUserId: "U1", teamId: null, source: "oauth" as const }],
      ["T1", "T2"],
    );
    expect(await two.worker.notifyPerson("kc|a", "x")).toEqual({ sent: 0 });
  });

  // TEST_SCENARIO: A link whose workspace is no longer active, or one that did not grant im:write, is skipped.
  it("skips an inactive workspace and one without im:write", async () => {
    const gone = await harness(
      [{ externalUserId: "U1", teamId: "T9", source: "oauth" as const }],
      ["T1"],
    );
    expect(await gone.worker.notifyPerson("kc|a", "x")).toEqual({ sent: 0 });

    const noScope = await harness(
      [{ externalUserId: "U1", teamId: "T1", source: "oauth" as const }],
      ["T1"],
    );
    noScope.gw.setGrantedScopes(["chat:write"]);
    expect(await noScope.worker.notifyPerson("kc|a", "x")).toEqual({
      sent: 0,
    });
  });
});
