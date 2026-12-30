// TEST_OVERVIEW: an artifact shared with Agents of any owner, on real Postgres: who finds it, which versions a listed Agent reads, and how two writers of one artifact are kept from dropping each other's work. The list and the version are stored in one transaction each, so a removal or a second publish that comes in between is seen. The object store is a map in memory.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "db";
import {
  accountOfUser,
  ROLES,
  type AgentResource,
  type SharedArtifactsService,
} from "api-server-api";
import { createArtifactLibraryRepository } from "../../modules/artifact-library/infrastructure/artifact-library-repository.js";
import {
  createArtifactLibraryService,
  type ArtifactLibraryDeps,
} from "../../modules/artifact-library/services/artifact-library-service.js";
import {
  createSharedArtifactsService,
  type SharedArtifactsDeps,
} from "../../modules/artifact-library/services/shared-artifacts-service.js";
import type { ArtifactService } from "../../modules/artifacts/services/artifact-service.js";
import { agentKeyCaller } from "../helpers/caller-context.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

const ADA = "ada";
const BEN = "ben";
const AGENTS: Record<
  string,
  { owner: string; restricted?: boolean; actsAsOwner?: boolean }
> = {
  writer: { owner: ADA },
  sibling: { owner: ADA },
  guest: { owner: BEN },
  vault: { owner: BEN, restricted: true },
};

let database: FreshDatabase;
let connections: ReturnType<typeof createDb>;
let bytes: Map<string, Buffer>;
let spendHeld: boolean;
let requests: unknown[];

beforeAll(async () => {
  database = await freshDatabase();
  connections = createDb(database.url);
});
afterAll(async () => {
  await connections?.sql.end({ timeout: 5 });
  await database?.drop();
});
beforeEach(() => {
  bytes = new Map();
  spendHeld = false;
  requests = [];
});

function store(): ArtifactService {
  const read = (key: string) => bytes.get(key) ?? null;
  return {
    maxBytes: 1024,
    put: async ({ key, content }) => void bytes.set(key, content),
    putStream: async ({ key, body }) =>
      void bytes.set(key, Buffer.from(await new Response(body).arrayBuffer())),
    get: async (key) => {
      const content = read(key);
      return (
        content && {
          key,
          content,
          contentType: "text/markdown",
          sizeBytes: content.byteLength,
          createdAt: new Date(),
        }
      );
    },
    getStream: async (key) => {
      const content = read(key);
      return (
        content && {
          stream: new Blob([new Uint8Array(content)]).stream(),
          contentType: "text/html",
          sizeBytes: content.byteLength,
        }
      );
    },
    getRange: async (key) => read(key),
    exists: async (key) => bytes.has(key),
    delete: async (key) => void bytes.delete(key),
    createUploadUrl: async () => null,
    verifyUpload: async (key) => ({
      contentType: "text/html",
      sizeBytes: read(key)?.byteLength ?? 0,
    }),
    stat: async () => null,
    createDownloadUrl: async () => null,
    createAgentDownloadUrl: async (key) => ({ url: key, expiresSeconds: 60 }),
  };
}

const agentResource = async (id: string): Promise<AgentResource | null> => {
  const agent = AGENTS[id];
  return agent
    ? {
        kind: "agent",
        id,
        account: {
          kind: "account",
          id: accountOfUser(agent.owner),
          owner: agent.owner,
        },
        parent: null,
        editors: [],
        actsAsOwner: agent.actsAsOwner === true,
        restricted: agent.restricted === true,
      }
    : null;
};
const describeAgent = async (id: string) =>
  AGENTS[id]
    ? {
        name: id,
        ownerName: AGENTS[id].owner,
        environment: false,
        restricted: AGENTS[id].restricted === true,
      }
    : null;

const noPageData = {
  published: async () => undefined,
  snapshotNow: async () => null,
  list: async () => [],
};

function library(surface: ArtifactLibraryDeps["surface"] = "ui") {
  return createArtifactLibraryService({
    repo: createArtifactLibraryRepository(connections.db),
    artifacts: store(),
    owner: ADA,
    surface,
    shareBaseUrl: "https://share.example.test",
    describeAgent,
    agentResource,
    isRestrictedAgent: async (id: string) => AGENTS[id]?.restricted === true,
    pageData: noPageData,
    scanPage: () => ({ calls: [], problems: [] }),
  } as unknown as ArtifactLibraryDeps);
}

function shared(agentId: string): SharedArtifactsService {
  return createSharedArtifactsService({
    caller: agentKeyCaller(agentId, ROLES.agent, {
      ownerSub: AGENTS[agentId]!.owner,
    }),
    repo: createArtifactLibraryRepository(connections.db),
    artifacts: store(),
    agentResource,
    describeAgent,
    ownerName: async (sub: string) => sub,
    agentState: async () => "live",
    ensureReady: async () => undefined,
    spendHeld: async () => spendHeld,
    agentApi: {
      request: async (_agentId: string, input: unknown) => {
        requests.push(input);
        return { ok: true, status: 200, contentType: null, body: "" };
      },
    },
    pageData: noPageData,
  } as unknown as SharedArtifactsDeps);
}

const publish = (id: string, content: string, expectedVersion?: number) =>
  library("other").update(
    id,
    { content, ...(expectedVersion ? { expectedVersion } : {}) },
    { agentId: "writer" },
  );

async function report(): Promise<string> {
  const { id } = await library().create(
    {
      title: "Report",
      description: "For the review",
      fileName: "r.md",
      content: "v1",
    },
    { author: "agent", agentId: "writer" },
  );
  await publish(id, "v2");
  return id;
}

const share = (id: string, agentId: string, canEdit = false) =>
  library().setSharing(id, {
    visibility: "restricted",
    addAgents: [{ agentId, canEdit }],
  });

describe("an artifact shared with an Agent", () => {
  // TEST_SCENARIO: nobody but a listed Agent finds the artifact, an Agent of the same owner included. The listed one reads what it is, from whom, and nothing about who else has access.
  it("is found by the Agent on its list and by no other", async () => {
    const id = await report();
    expect(await shared("guest").get(id)).toBeNull();
    await share(id, "guest");
    const [listed] = await shared("guest").sharedWith("guest");
    expect(listed).toMatchObject({
      id,
      title: "Report",
      description: "For the review",
      agentName: "writer",
      ownerName: ADA,
      canEdit: false,
      version: 2,
    });
    expect(listed).not.toHaveProperty("viewers");
    expect(listed).not.toHaveProperty("sourcePath");
    expect(await shared("sibling").get(id)).toBeNull();
    await expect(shared("sibling").getContent(id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  // TEST_SCENARIO: the Agent reads the version current when it was added and later ones, its own among them. While the artifact is private it reads nothing, and what was published then stays hidden once it is shared again.
  it("shows the versions from the Agent's time on the list", async () => {
    const id = await report();
    await share(id, "guest");
    await publish(id, "v3");
    const guest = shared("guest");
    expect((await guest.getContent(id, 2)).content).toBe("v2");
    await expect(guest.getContent(id, 1)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await library().setSharing(id, { visibility: "private" });
    expect(await guest.get(id)).toBeNull();
    await publish(id, "secret");
    await publish(id, "v5");
    await library().setSharing(id, { visibility: "restricted" });
    expect((await guest.getContent(id)).content).toBe("v5");
    await expect(guest.getContent(id, 4)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  // TEST_SCENARIO: an Agent set to act as its owner is no Agent to the platform and reads nothing it is listed for, so its list shows nothing either. The entry stays, and works again once it acts as itself.
  it("is not listed for an Agent while it acts as its owner", async () => {
    const id = await report();
    await share(id, "guest");
    const listed = async () =>
      (await shared("guest").sharedWith("guest")).map((a) => a.id);
    AGENTS.guest!.actsAsOwner = true;
    expect(await listed()).toEqual([]);
    AGENTS.guest!.actsAsOwner = false;
    expect(await listed()).toContain(id);
  });

  // TEST_SCENARIO: an artifact past its retention date is gone for the Agent at once, before the sweep deletes it.
  it("is gone once it expired", async () => {
    const id = await report();
    await share(id, "guest");
    await connections.sql`update library_artifacts set expires_at = now() - interval '1 minute' where id = ${id}`;
    const listed = await shared("guest").sharedWith("guest");
    expect(listed.map((a) => a.id)).not.toContain(id);
    expect(await shared("guest").get(id)).toBeNull();
  });
});

describe("who puts an Agent on the list", () => {
  // TEST_SCENARIO: an Agent's own key never changes the list, and a person is refused an Agent the share would not serve.
  it("is a person, and only for an Agent the share serves", async () => {
    const id = await report();
    const add = (agentId: string, surface?: ArtifactLibraryDeps["surface"]) =>
      library(surface).setSharing(id, {
        visibility: "restricted",
        addAgents: [{ agentId, canEdit: false }],
      });
    await expect(add("guest", "other")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    for (const agentId of ["vault", "writer", "nobody"])
      await expect(add(agentId)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await add("guest", "cli");
    expect(await library().agentViewers(id)).toMatchObject([
      { agentId: "guest", canEdit: false, lastReadAt: null },
    ]);
  });
});

describe("two writers of one artifact", () => {
  // TEST_SCENARIO: an Agent that may only view is refused. One that may edit names the version it started from after someone else wrote the newest; the artifact's own Agent does too, after the guest wrote.
  it("each name the version they changed after the other wrote", async () => {
    const id = await report();
    await share(id, "guest");
    const guest = shared("guest");
    await expect(
      guest.publish({ id, content: "x", expectedVersion: 2 }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await share(id, "guest", true);
    await expect(guest.publish({ id, content: "x" })).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("Version 2"),
    });
    expect(
      await guest.publish({ id, content: "guest", expectedVersion: 2 }),
    ).toMatchObject({ version: 3 });
    await expect(publish(id, "old")).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("published by guest"),
    });
    expect(await publish(id, "v4", 3)).toMatchObject({ version: 4 });
    const versions = await library().listVersions(id);
    expect(versions.map((v) => v.sharedAgentName)).toEqual([
      null,
      null,
      "guest",
      null,
    ]);
  });

  // TEST_SCENARIO: a report that only its own Agent writes needs no version named, also after its owner corrected it in the app.
  it("ask nothing new of an artifact only its own Agent writes", async () => {
    const id = await report();
    await library().update(
      id,
      { content: "fixed by Ada", expectedVersion: 2 },
      { user: true },
    );
    expect(await publish(id, "v4")).toMatchObject({ version: 4 });
  });

  // TEST_SCENARIO: both start from the newest version at the same moment. One is stored and the other is told, and the bytes of the refused one are deleted.
  it("never both win from one version", async () => {
    const id = await report();
    await share(id, "guest", true);
    const outcomes = await Promise.allSettled([
      shared("guest").publish({ id, content: "guest", expectedVersion: 2 }),
      publish(id, "writer", 2),
    ]);
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    expect(await library().get(id)).toMatchObject({ version: 3 });
    expect(bytes.size).toBe(3);
  });

  // TEST_SCENARIO: the owner takes the Agent off the list after its publish was let in and before it is stored: nothing is published.
  it("stop an Agent taken off the list while it publishes", async () => {
    const id = await report();
    await share(id, "guest", true);
    const repo = createArtifactLibraryRepository(connections.db);
    await library().setSharing(id, { removeAgents: ["guest"] });
    expect(
      await repo.advanceVersion(
        id,
        ADA,
        2,
        { version: 3 },
        { author: "agent", agentId: "guest", contributor: true },
      ),
    ).toBeNull();
    expect(await library().get(id)).toMatchObject({ version: 2 });
  });

  // TEST_SCENARIO: a guest's upload lies in its own owner's staging space. It is copied under the artifact owner's key with the artifact's own media type, and the upload is deleted. Nobody publishes another account's upload.
  it("store a guest's upload with the artifact owner's files", async () => {
    const id = await report();
    await share(id, "guest", true);
    bytes.set(`library/${BEN}/staging/u/r.md`, Buffer.from("uploaded"));
    bytes.set(`library/${ADA}/staging/u/r.md`, Buffer.from("ada's"));
    const guest = shared("guest");
    await expect(
      guest.publish({
        id,
        uploadRef: `library/${ADA}/staging/u/r.md`,
        expectedVersion: 2,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      await guest.publish({
        id,
        uploadRef: `library/${BEN}/staging/u/r.md`,
        expectedVersion: 2,
      }),
    ).toMatchObject({
      version: 3,
      contentType: expect.stringContaining("text/markdown"),
    });
    expect((await guest.getContent(id)).content).toBe("uploaded");
    expect(bytes.has(`library/${BEN}/staging/u/r.md`)).toBe(false);
    expect((await guest.downloadUrl(id)).url).toMatch(`library/${ADA}/${id}/`);
  });
});

describe("an interactive page shared with an Agent", () => {
  // TEST_SCENARIO: the Agent sends the page's server requests as a viewer named by its id, and never edits the page. At the spend limit of the page's Agent nothing is sent.
  it("takes the Agent's requests and none of its versions", async () => {
    const { id } = await library().create(
      { title: "Board", fileName: "b.html", content: "<p>", kind: "html" },
      { author: "agent", agentId: "writer" },
    );
    await connections.sql`update library_artifacts set interactive = true where id = ${id}`;
    await expect(share(id, "guest", true)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await share(id, "guest");
    const guest = shared("guest");
    await guest.callApi({ id, method: "GET", path: "/tasks" });
    expect(requests).toEqual([
      {
        method: "GET",
        path: "/tasks",
        caller: { role: "viewer", email: null, sub: "guest" },
      },
    ]);
    await expect(
      guest.publish({ id, content: "x", expectedVersion: 1 }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    spendHeld = true;
    await expect(
      guest.callApi({ id, method: "GET", path: "/tasks" }),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(requests).toHaveLength(1);
  });
});
