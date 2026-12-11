// TEST_OVERVIEW: the artifact library procedures an Agent's own key publishes and reads with, through the CLI, in place of the artifact tools. Writing page data and asking for an upload link need `artifacts:manage`, so an Agent's key writes only its own artifacts and never a sub-agent's, whose `parentAgent` role reads them only. A download link needs `artifacts:read`, as reading the artifact does: the Agent's own and its sub-agents' artifacts, never another Agent's, nor one of the owner's own, nor one of another account. A publish carries its page data to the service in the same call. The owner's folders stay the owner's: an Agent's key is refused them.
import { describe, expect, it, vi } from "vitest";
import { ROLES, type Authenticated } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import {
  agentKeyCaller,
  callerContext,
  signedIn,
} from "../helpers/caller-context.js";

const OWNER = "owner-1";
const SELF = "agent-a";
const SUB = "agent-sub";
const OTHER = "agent-b";

const ARTIFACTS: Record<string, { owner: string; agentId: string | null }> = {
  own: { owner: OWNER, agentId: SELF },
  sub: { owner: OWNER, agentId: SUB },
  other: { owner: OWNER, agentId: OTHER },
  owners: { owner: OWNER, agentId: null },
  foreign: { owner: "owner-2", agentId: "agent-z" },
};

/* UNIT_BOUNDARY_DESCRIPTION: the key the platform issues an Agent: `agent` on itself and `parentAgent` on its sub-agents. */
const agentKey: Authenticated = agentKeyCaller(SELF, ROLES.agent, {
  subAgents: ROLES.parentAgent,
  ownerSub: OWNER,
});

function setup(caller: Authenticated) {
  const artifactLibrary = {
    writePageData: vi.fn(async () => []),
    createUploadUrl: vi.fn(async () => ({ url: "u", uploadRef: "r" })),
    createAgentDownloadUrl: vi.fn(async () => ({ url: "d" })),
    create: vi.fn(async () => ({ id: "new" })),
    update: vi.fn(async () => ({ id: "own" })),
    createFolder: vi.fn(async () => ({ id: "f1" })),
    updateFolder: vi.fn(async () => ({ id: "f1" })),
    deleteFolder: vi.fn(async () => {}),
  };
  const ctx = callerContext({ artifactLibrary }, caller, {
    ownerOf: (agentId) => (agentId === "agent-z" ? "owner-2" : OWNER),
    parents: { [SUB]: SELF },
    records: { artifact: async (id) => ARTIFACTS[id] ?? null },
  });
  markTermsProven(ctx);
  return { api: appRouter.createCaller(ctx), artifactLibrary };
}

const piece = { name: "data/a.json", content: "{}" };

describe("an Agent's key on the artifact library", () => {
  // TEST_SCENARIO: the Agent writes page data of its own page; a sub-agent's page, another Agent's, the owner's own and another account's are refused before the service is asked.
  it("writes page data of its own artifacts only", async () => {
    const { api, artifactLibrary } = setup(agentKey);
    await api.artifactLibrary.writePageData({ id: "own", pieces: [piece] });
    expect(artifactLibrary.writePageData).toHaveBeenCalledWith("own", {
      pieces: [piece],
    });
    for (const id of ["sub", "other", "owners", "foreign", "missing"])
      await expect(
        api.artifactLibrary.writePageData({ id, deleteNames: ["a"] }),
      ).rejects.toMatchObject({
        code: id === "sub" ? "FORBIDDEN" : "NOT_FOUND",
      });
    expect(artifactLibrary.writePageData).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: a write that names nothing to write or delete is refused as invalid input.
  it("refuses a page data write that names nothing", async () => {
    const { api } = setup(agentKey);
    await expect(
      api.artifactLibrary.writePageData({ id: "own" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  // TEST_SCENARIO: a download link of its own or its sub-agent's artifact is minted for the Agent that asks; another Agent's, the owner's own and another account's are not found.
  it("gets download links for what it reads, naming itself", async () => {
    const { api, artifactLibrary } = setup(agentKey);
    await api.artifactLibrary.downloadUrl({ id: "own", version: 2 });
    await api.artifactLibrary.downloadUrl({ id: "sub" });
    expect(artifactLibrary.createAgentDownloadUrl.mock.calls).toEqual([
      ["own", 2, expect.objectContaining({ kind: "agent", id: SELF })],
      ["sub", undefined, expect.objectContaining({ kind: "agent", id: SELF })],
    ]);
    for (const id of ["other", "owners", "foreign"])
      await expect(
        api.artifactLibrary.downloadUrl({ id }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(artifactLibrary.createAgentDownloadUrl).toHaveBeenCalledTimes(2);
  });

  // TEST_SCENARIO: an upload link needs `artifacts:manage` on the Agent itself; a key whose own list lacks it is refused.
  it("gets an upload link only while it may publish", async () => {
    const { api, artifactLibrary } = setup(agentKey);
    await api.artifactLibrary.uploadUrl({ fileName: "arch.png" });
    expect(artifactLibrary.createUploadUrl).toHaveBeenCalledWith("arch.png");

    const readOnly = setup(
      agentKeyCaller(SELF, ["artifacts:read"], { ownerSub: OWNER }),
    );
    await expect(
      readOnly.api.artifactLibrary.uploadUrl({ fileName: "arch.png" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(readOnly.artifactLibrary.createUploadUrl).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a publish and a new version hand their page data to the service in the same call, so the page check sees the pieces the page reads; publishing for a sub-agent is refused.
  it("publishes with page data, for itself only", async () => {
    const { api, artifactLibrary } = setup(agentKey);
    await api.artifactLibrary.create({
      title: "Costs",
      content: "<html></html>",
      interactive: true,
      data: [piece],
    });
    expect(artifactLibrary.create).toHaveBeenCalledWith(
      { title: "Costs", content: "<html></html>", interactive: true },
      { author: "agent", agentId: SELF },
      { pieces: [piece] },
    );
    await api.artifactLibrary.update({ id: "own", data: [piece] });
    expect(artifactLibrary.update).toHaveBeenCalledWith(
      "own",
      {},
      { agentId: SELF },
      { pieces: [piece] },
    );
    await expect(
      api.artifactLibrary.create({ title: "x", content: "y", agentId: SUB }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(artifactLibrary.create).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: the Session a publish names reaches the service with the version, and decides no access: publishing for a sub-agent or onto another Agent's artifact is refused the same with it.
  it("passes the publishing Session on, and is refused the same with one", async () => {
    const { api, artifactLibrary } = setup(agentKey);
    await api.artifactLibrary.create({
      title: "Report",
      content: "# r",
      sessionId: "s-1",
    });
    expect(artifactLibrary.create).toHaveBeenCalledWith(
      { title: "Report", content: "# r", sessionId: "s-1" },
      { author: "agent", agentId: SELF },
      undefined,
    );
    await api.artifactLibrary.update({
      id: "own",
      content: "# v2",
      sessionId: "s-1",
    });
    expect(artifactLibrary.update).toHaveBeenCalledWith(
      "own",
      { content: "# v2", sessionId: "s-1" },
      { agentId: SELF },
      undefined,
    );
    await expect(
      api.artifactLibrary.create({
        title: "x",
        content: "y",
        agentId: SUB,
        sessionId: "s-1",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      api.artifactLibrary.update({ id: "sub", content: "z", sessionId: "s-1" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const id of ["other", "owners", "foreign"])
      await expect(
        api.artifactLibrary.update({ id, content: "z", sessionId: "s-1" }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(artifactLibrary.create).toHaveBeenCalledTimes(1);
    expect(artifactLibrary.update).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: the owner's folders are account data: an Agent's key is refused making, renaming and deleting them, while the owner signed in goes through.
  it("is refused the owner's folders", async () => {
    const { api, artifactLibrary } = setup(agentKey);
    await expect(
      api.artifactLibrary.createFolder({ name: "Reports" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      api.artifactLibrary.updateFolder({ id: "f1", name: "x" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      api.artifactLibrary.deleteFolder({ id: "f1" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(artifactLibrary.createFolder).not.toHaveBeenCalled();

    const owner = setup(signedIn(OWNER));
    await owner.api.artifactLibrary.createFolder({ name: "Reports" });
    expect(owner.artifactLibrary.createFolder).toHaveBeenCalledWith("Reports");
  });
});
