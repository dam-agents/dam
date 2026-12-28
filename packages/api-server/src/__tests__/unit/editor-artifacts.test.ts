// TEST_OVERVIEW: An Agent Editor reads a Shared Agent's artifacts through the one decision (#7115): listing them by the Agent, and opening one by its id, are decided on the Agent the artifact belongs to. An artifact of the owner's other Agent, or one of the owner's own uploads, reads as not found, and the library is never asked. A page's chat is the owner's alone, so the library is told who acts in an open or a list of it, and refuses everyone but the page's owner.
import { describe, expect, it, vi } from "vitest";
import type { Authenticated } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import {
  type AccessWorld,
  callerContext,
  signedIn,
} from "../helpers/caller-context.js";

const ADA = "ada";
const BEN = signedIn("ben", { email: "ben@example.com" });

/* UNIT_BOUNDARY_DESCRIPTION: Ada's account: triage, which Ben edits; scratch, which nobody shares; and their artifacts, plus an upload of Ada's own that belongs to no Agent. */
const WORLD: AccessWorld = {
  ownerOf: (agentId) =>
    agentId === "triage" || agentId === "scratch" ? ADA : null,
  editors: { triage: ["ben@example.com"] },
  records: {
    artifact: async (id) =>
      ({
        "art-triage": { owner: ADA, agentId: "triage" },
        "art-scratch": { owner: ADA, agentId: "scratch" },
        "art-upload": { owner: ADA, agentId: null },
      })[id] ?? null,
  },
};

function setup(caller: Authenticated) {
  const artifactLibrary = {
    list: vi.fn(async () => []),
    get: vi.fn(async (id: string) => ({ id })),
    getContent: vi.fn(async (id: string) => ({ id })),
    getPreview: vi.fn(async () => ({
      html: "<p></p>",
      sealed: false,
      staticPage: false,
    })),
    listVersions: vi.fn(async () => []),
    openConversation: vi.fn(async () => ({
      ok: false,
      reason: "invalid-request",
    })),
    listConversations: vi.fn(async () => ({
      ok: false,
      reason: "invalid-request",
    })),
    sendPrompt: vi.fn(async () => ({ ok: false, reason: "not-allowed" })),
    callAgentApi: vi.fn(async () => ({ ok: false, reason: "not-allowed" })),
  };
  const ctx = callerContext({ artifactLibrary }, caller, WORLD);
  markTermsProven(ctx);
  return { api: appRouter.createCaller(ctx), artifactLibrary };
}

/* UNIT_BOUNDARY_DESCRIPTION: every call that reads one artifact by its id. */
const READS_BY_ID = [
  [
    "get",
    (api: ReturnType<typeof setup>["api"], id: string) =>
      api.artifactLibrary.get({ id }),
  ],
  [
    "getContent",
    (api: ReturnType<typeof setup>["api"], id: string) =>
      api.artifactLibrary.getContent({ id }),
  ],
  [
    "preview",
    (api: ReturnType<typeof setup>["api"], id: string) =>
      api.artifactLibrary.preview({ id }),
  ],
  [
    "listVersions",
    (api: ReturnType<typeof setup>["api"], id: string) =>
      api.artifactLibrary.listVersions({ id }),
  ],
] as const;

describe("an Agent Editor and the Shared Agent's artifacts", () => {
  // TEST_SCENARIO: Ben opens triage's chat, whose Artifacts panel lists the artifacts of triage: the call is decided on triage, where Ben is an editor, and the library is asked for them.
  it("lists the Shared Agent's artifacts", async () => {
    const { api, artifactLibrary } = setup(BEN);
    await api.artifactLibrary.list({ agentId: "triage" });
    expect(artifactLibrary.list).toHaveBeenCalledWith({ agentId: "triage" });
  });

  // TEST_SCENARIO: Ben opens one of triage's artifacts by its id, in each of the four ways; each is decided on triage, the Agent the artifact belongs to, and allowed.
  it.each(READS_BY_ID)(
    "opens a Shared Agent's artifact with %s",
    async (_, read) => {
      const { api } = setup(BEN);
      await expect(read(api, "art-triage")).resolves.toBeDefined();
    },
  );

  // TEST_SCENARIO: Ben names an artifact of scratch, Ada's Agent he does not edit, or an upload of Ada's own; he holds no role on either, so each reads as not found and the library is not asked.
  it.each(READS_BY_ID)(
    "finds no artifact of the owner's other Agent, nor an upload, with %s",
    async (_, read) => {
      const { api, artifactLibrary } = setup(BEN);
      for (const id of ["art-scratch", "art-upload"])
        await expect(read(api, id)).rejects.toMatchObject({
          code: "NOT_FOUND",
        });
      expect(artifactLibrary.get).not.toHaveBeenCalled();
      expect(artifactLibrary.getContent).not.toHaveBeenCalled();
      expect(artifactLibrary.getPreview).not.toHaveBeenCalled();
      expect(artifactLibrary.listVersions).not.toHaveBeenCalled();
    },
  );

  // TEST_SCENARIO: Ben asks for the artifacts of scratch, which he does not edit: not found, and the library is not asked.
  it("finds no list of an Agent the editor does not edit", async () => {
    const { api, artifactLibrary } = setup(BEN);
    await expect(
      api.artifactLibrary.list({ agentId: "scratch" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(artifactLibrary.list).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: Ben opens and lists the chat of a page of triage. Whichever account the call runs in, the library is told that Ben acts, not Ada, so it can refuse him as not the page's owner.
  it("tells the library that the editor acts in a page's chat", async () => {
    const { api, artifactLibrary } = setup(BEN);
    await api.artifactLibrary.openConversation({
      artifactId: "art-triage",
      conversation: "main",
    });
    await api.artifactLibrary.listConversations({ artifactId: "art-triage" });
    const ben = expect.objectContaining({
      actor: expect.objectContaining({ kind: "user", id: "ben" }),
    });
    expect(artifactLibrary.openConversation).toHaveBeenCalledWith(
      expect.objectContaining({ artifactId: "art-triage" }),
      ben,
    );
    expect(artifactLibrary.listConversations).toHaveBeenCalledWith(
      { artifactId: "art-triage" },
      ben,
    );
  });

  // TEST_SCENARIO: a button on a page of triage asks its Agent something: decided on triage, so Ben's click reaches the library, and the same click on a page of scratch is not found.
  it("asks a Shared Agent through its page, and no other Agent", async () => {
    const { api, artifactLibrary } = setup(BEN);
    const ask = async (artifactId: string) => {
      await api.artifactLibrary.sendPrompt({ artifactId, prompt: "go" });
      await api.artifactLibrary.callAgentApi({
        artifactId,
        method: "GET",
        path: "/",
      });
    };
    await ask("art-triage");
    await expect(ask("art-scratch")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(artifactLibrary.sendPrompt).toHaveBeenCalledTimes(1);
    expect(artifactLibrary.callAgentApi).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: Ada, the owner, opens her own upload, which belongs to no Agent: it is decided on her account, where she is the owner.
  it("lets the owner open her own upload", async () => {
    const { api } = setup(signedIn(ADA));
    await expect(
      api.artifactLibrary.get({ id: "art-upload" }),
    ).resolves.toEqual({ id: "art-upload" });
  });
});
