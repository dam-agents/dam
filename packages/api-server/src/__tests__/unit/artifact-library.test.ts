import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_CONTENT_TYPE,
  defaultFileName,
  detectKind,
  effectiveContentType,
  extensionOf,
} from "../../modules/artifact-library/domain/artifact-kind.js";
import { generateSlug } from "../../modules/artifact-library/domain/share-crypto.js";
import {
  isOwnStagingKey,
  stagingKey,
  versionKey,
} from "../../modules/artifact-library/domain/storage-key.js";
import {
  artifactScopeOf,
  createArtifactLibraryService,
} from "../../modules/artifact-library/services/artifact-library-service.js";
import type { PageConversationAgent } from "../../modules/artifact-library/infrastructure/page-conversation-agent.js";
import {
  renderSealedShell,
  renderTextKindInner,
} from "../../modules/artifact-library/viewer/renderer.js";
import { createShareViewerService } from "../../modules/artifact-library/services/share-viewer-service.js";
import type {
  ArtifactLibraryRepository,
  ArtifactRow,
  FolderRow,
} from "../../modules/artifact-library/infrastructure/artifact-library-repository.js";
import type { AgentApiClient } from "../../modules/artifact-library/infrastructure/agent-api-client.js";
import type { ViewerPromptDelivery } from "../../modules/artifact-library/services/share-bridge-service.js";
import type { ArtifactService } from "../../modules/artifacts/services/artifact-service.js";
import { pageDataStub } from "../helpers/page-data-stub.js";
import type { StaticPages } from "../../modules/artifact-library/domain/static-pages.js";
import { createStaticPages } from "../../modules/artifact-library/infrastructure/static-page-renderer.js";
import { scanPageScripts } from "../../modules/artifact-library/infrastructure/page-script-scanner.js";

describe("share-crypto — slugs", () => {
  it("generates unguessable url-safe slugs", () => {
    const slugs = new Set(Array.from({ length: 100 }, generateSlug));
    expect(slugs.size).toBe(100);
    for (const slug of slugs) expect(slug).toMatch(/^[A-Za-z0-9_-]{10,}$/);
  });
});

describe("artifact-kind detection", () => {
  it("maps extensions first", () => {
    expect(detectKind({ fileName: "index.html" })).toBe("html");
    expect(detectKind({ fileName: "App.jsx" })).toBe("jsx");
    expect(detectKind({ fileName: "notes.md" })).toBe("markdown");
    expect(detectKind({ fileName: "main.py" })).toBe("code");
    expect(detectKind({ fileName: "data.csv" })).toBe("text");
    expect(detectKind({ fileName: "photo.png" })).toBe("binary");
  });

  it("takes a generic stored type from the file name's extension", () => {
    for (const generic of [
      "application/x-www-form-urlencoded",
      "application/octet-stream",
      "",
    ]) {
      expect(effectiveContentType("chart.png", generic)).toBe("image/png");
      expect(effectiveContentType("photo.JPG", generic)).toBe("image/jpeg");
      expect(effectiveContentType("diagram.pdf", generic)).toBe(
        "application/pdf",
      );
    }
  });

  it("keeps a type the uploader stated", () => {
    expect(effectiveContentType("chart.png", "image/webp")).toBe("image/webp");
    expect(effectiveContentType("report.pdf", "application/pdf")).toBe(
      "application/pdf",
    );
    expect(effectiveContentType("notes.txt", "text/plain; charset=utf-8")).toBe(
      "text/plain; charset=utf-8",
    );
  });

  /**
   * TEST_SCENARIO: resolving a type from the name must never turn a stored
   * generic blob into active content the share page would render inline where
   * it served an attachment before — HTML, and SVG with its scripts.
   */
  it("never resolves active content from the name", () => {
    expect(effectiveContentType("page.html", "application/octet-stream")).toBe(
      "application/octet-stream",
    );
    expect(
      effectiveContentType("logo.svg", "application/x-www-form-urlencoded"),
    ).toBe("application/octet-stream");
  });

  it("reports a generic blob it cannot name as octet-stream", () => {
    expect(
      effectiveContentType("bundle.zip", "application/x-www-form-urlencoded"),
    ).toBe("application/octet-stream");
    expect(effectiveContentType("bundle.zip", "")).toBe(
      "application/octet-stream",
    );
  });

  it("sniffs content when there is no useful extension", () => {
    expect(
      detectKind({ content: Buffer.from("<!DOCTYPE html><html></html>") }),
    ).toBe("html");
    expect(
      detectKind({ content: Buffer.from('import React from "react";') }),
    ).toBe("jsx");
    expect(
      detectKind({ content: Buffer.from("export default function App() {}") }),
    ).toBe("jsx");
    expect(detectKind({ content: Buffer.from("plain notes") })).toBe("text");
    expect(detectKind({ content: Buffer.from([0x89, 0x50, 0x00, 0x47]) })).toBe(
      "binary",
    );
  });

  it("falls back to the content type when the extension is unknown", () => {
    expect(
      detectKind({ fileName: "page.mdx", contentType: "text/markdown" }),
    ).toBe("markdown");
    expect(
      detectKind({
        fileName: "results.jsonl",
        contentType: "application/json",
      }),
    ).toBe("code");
    expect(
      detectKind({
        fileName: "notes.rst",
        contentType: "text/plain",
        content: Buffer.from("plain notes"),
      }),
    ).toBe("text");
    expect(detectKind({ fileName: "big.rst", contentType: "text/plain" })).toBe(
      "text",
    );
    expect(
      detectKind({ fileName: "chart.svg", contentType: "image/svg+xml" }),
    ).toBe("binary");
    expect(
      detectKind({ fileName: "index.html", contentType: "text/plain" }),
    ).toBe("html");
  });

  it("lets HTML anchors win over embedded React signals (slop rule)", () => {
    const htmlWithReact = `<!DOCTYPE html><html><body><script>const {useState} = React;</script></body></html>`;
    expect(detectKind({ content: Buffer.from(htmlWithReact) })).toBe("html");
  });

  it("prefers the explicit kind over everything", () => {
    expect(detectKind({ explicit: "text", fileName: "index.html" })).toBe(
      "text",
    );
  });

  it("derives sane fallback file names and content types", () => {
    expect(defaultFileName("Weekly Report #7", "markdown")).toBe(
      "weekly-report-7.md",
    );
    expect(extensionOf("a/b/c.tar.gz")).toBe("gz");
    expect(DEFAULT_CONTENT_TYPE.html).toContain("text/html");
  });
});

describe("storage keys", () => {
  it("scopes staging keys per owner", () => {
    const key = stagingKey("owner-a", "report.html");
    expect(isOwnStagingKey("owner-a", key)).toBe(true);
    expect(isOwnStagingKey("owner-b", key)).toBe(false);
  });

  it("sanitizes hostile basenames", () => {
    const key = versionKey("o", "id", 1, '../..\\evil"name\n.html');
    expect(key).toBe(`library/o/id/v1/${key.split("/").pop()}`);
    expect(key.split("/").pop()).toMatch(/^[A-Za-z0-9._-]+$/);
  });
});

function artifactRow(overrides: Partial<ArtifactRow>): ArtifactRow {
  return {
    id: "a1",
    owner: "o1",
    agentId: null,
    folderId: null,
    sourcePath: null,
    icon: null,
    description: null,
    title: "T",
    slug: "slug-a",
    kind: "html",
    contentType: "text/html",
    fileName: "t.html",
    storageRef: "library/o1/a1/v1/t.html",
    sizeBytes: 10,
    version: 1,
    visibility: "public",
    interactive: false,
    agentRestricted: false,
    expiresAt: null,
    viewCount: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function fakeRepo(
  artifacts: ArtifactRow[],
  folders: FolderRow[] = [],
): ArtifactLibraryRepository {
  const notImplemented = () => {
    throw new Error("not implemented in fake");
  };
  const viewers = new Map<string, string[]>();
  const holdsOthers = (folderId: string, onlyAgentId: string | undefined) =>
    onlyAgentId !== undefined &&
    artifacts.some((a) => a.folderId === folderId && a.agentId !== onlyAgentId);
  return {
    insertArtifact: notImplemented,
    attributeVersion: () => Promise.resolve(true),
    getArtifact: (id, owner) =>
      Promise.resolve(
        artifacts.find((a) => a.id === id && a.owner === owner) ?? null,
      ),
    getArtifactBySlug: (slug) =>
      Promise.resolve(artifacts.find((a) => a.slug === slug) ?? null),
    listArtifacts: (query) =>
      Promise.resolve(
        artifacts.filter(
          (a) =>
            a.owner === query.owner &&
            (query.agentId === undefined || a.agentId === query.agentId),
        ),
      ),
    listSharedInFolder: (folderId) =>
      Promise.resolve(
        artifacts.filter(
          (a) => a.folderId === folderId && a.visibility === "public",
        ),
      ),
    countSharedInFolder: (folderId) =>
      Promise.resolve(
        artifacts.filter(
          (a) => a.folderId === folderId && a.visibility === "public",
        ).length,
      ),
    updateArtifact: (id, owner, patch) => {
      const row = artifacts.find((a) => a.id === id && a.owner === owner);
      if (!row) return Promise.resolve(null);
      Object.assign(row, patch, { updatedAt: new Date() });
      return Promise.resolve(row);
    },
    deleteArtifactWithVersions: (id, owner) => {
      const index = artifacts.findIndex(
        (a) => a.id === id && a.owner === owner,
      );
      if (index === -1) return Promise.resolve(null);
      const [artifact] = artifacts.splice(index, 1);
      return Promise.resolve({
        artifact: artifact!,
        versions: [],
        dataRefs: [],
      });
    },
    incrementViewCount: () => Promise.resolve(),
    advanceVersion: notImplemented,
    listVersions: () => Promise.resolve([]),
    getVersion: () => Promise.resolve(null),
    listAgentViewers: () => Promise.resolve([]),
    getArtifactOfAnyOwner: notImplemented,
    listSharedWithAgent: notImplemented,
    recordAgentRead: notImplemented,
    listViewers: (id) => Promise.resolve(viewers.get(id) ?? []),
    listViewersForMany: (ids) =>
      Promise.resolve(
        new Map(
          ids
            .filter((id) => viewers.has(id))
            .map((id) => [id, viewers.get(id)!]),
        ),
      ),
    updateSharing: (id, owner, patch, nextLists) => {
      const row = artifacts.find((a) => a.id === id && a.owner === owner);
      if (!row) return Promise.resolve(null);
      const before = { ...row };
      const { emails } = nextLists(before, {
        emails: [...(viewers.get(id) ?? [])],
        agents: [],
      });
      Object.assign(row, patch, { updatedAt: new Date() });
      if (emails !== undefined) viewers.set(id, [...emails]);
      return Promise.resolve({
        before,
        after: row,
        viewers: viewers.get(id) ?? [],
        agents: [],
      });
    },
    insertFolder: notImplemented,
    getFolder: (id, owner) =>
      Promise.resolve(
        folders.find((f) => f.id === id && f.owner === owner) ?? null,
      ),
    getFolderBySlug: (slug) =>
      Promise.resolve(folders.find((f) => f.slug === slug) ?? null),
    listFolders: (owner, countAgentId) =>
      Promise.resolve(
        folders
          .filter((f) => f.owner === owner)
          .map((f) => ({
            ...f,
            artifactCount: artifacts.filter(
              (a) =>
                a.folderId === f.id &&
                (countAgentId === undefined || a.agentId === countAgentId),
            ).length,
          })),
      ),
    updateFolder: (id, owner, patch, onlyAgentId) => {
      const folder = folders.find((f) => f.id === id && f.owner === owner);
      if (!folder) return Promise.resolve({ outcome: "missing" as const });
      if (holdsOthers(id, onlyAgentId))
        return Promise.resolve({ outcome: "holds-others" as const });
      Object.assign(folder, patch, { updatedAt: new Date() });
      return Promise.resolve({ outcome: "done" as const, value: folder });
    },
    deleteFolder: (id, owner, onlyAgentId) => {
      const index = folders.findIndex((f) => f.id === id && f.owner === owner);
      if (index === -1) return Promise.resolve({ outcome: "missing" as const });
      if (holdsOthers(id, onlyAgentId))
        return Promise.resolve({ outcome: "holds-others" as const });
      folders.splice(index, 1);
      return Promise.resolve({
        outcome: "done" as const,
        value: true as const,
      });
    },
    listRestrictedAgentIds: async () => [],
    listOfRestrictedAgent: async () => [],
    listExpiredBefore: (cutoff, limit) =>
      Promise.resolve(
        artifacts
          .filter((a) => a.expiresAt !== null && a.expiresAt < cutoff)
          .slice(0, limit),
      ),
  };
}

function stubArtifacts(
  overrides: Partial<ArtifactService> = {},
): ArtifactService {
  const notImplemented = () => {
    throw new Error("not implemented in stub");
  };
  return {
    maxBytes: 10 * 1024 * 1024,
    put: notImplemented,
    putStream: notImplemented,
    get: () => Promise.resolve(null),
    getStream: notImplemented,
    getRange: notImplemented,
    exists: notImplemented,
    delete: () => Promise.resolve(),
    createUploadUrl: notImplemented,
    verifyUpload: notImplemented,
    stat: notImplemented,
    createDownloadUrl: notImplemented,
    createAgentDownloadUrl: notImplemented,
    ...overrides,
  };
}

const fakeArtifacts = stubArtifacts();

const notSealed = () => Promise.resolve(false);

function idleAgentApiDeps(): {
  staticPages: StaticPages;
  ensureReady: (agentId: string) => Promise<void>;
  agentApi: AgentApiClient;
  prompts: ViewerPromptDelivery;
  conversations: PageConversationAgent;
} {
  return {
    staticPages: createStaticPages({
      insideHosts: [],
      leaving: "/leaving",
      self: "",
    }),
    ensureReady: () => Promise.resolve(),
    agentApi: {
      request: () => Promise.reject(new Error("agent api not expected")),
    },
    prompts: {
      deliver: () => Promise.reject(new Error("prompt not expected")),
    },
    conversations: {
      spendHeld: () => Promise.reject(new Error("conversation not expected")),
      pagePick: () => Promise.reject(new Error("conversation not expected")),
      channelPair: () => Promise.reject(new Error("conversation not expected")),
      settled: () => Promise.reject(new Error("conversation not expected")),
      sessions: () => Promise.reject(new Error("conversation not expected")),
    },
  };
}

describe("share viewer resolution", () => {
  it("resolves only public artifacts — private reads as not-found", async () => {
    const viewer = createShareViewerService({
      agentResource: async () => null,
      repo: fakeRepo([artifactRow({ visibility: "private" })]),
      artifacts: fakeArtifacts,
    });
    await expect(viewer.resolveArtifact("slug-a")).resolves.toEqual({
      state: "not-found",
    });
  });

  it("410s an expired artifact, flagging the grace window", async () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000);
    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000);
    const viewer = createShareViewerService({
      agentResource: async () => null,
      repo: fakeRepo([
        artifactRow({ slug: "recent", expiresAt: twoDaysAgo }),
        artifactRow({ id: "a2", slug: "old", expiresAt: tenDaysAgo }),
      ]),
      artifacts: fakeArtifacts,
    });
    await expect(viewer.resolveArtifact("recent")).resolves.toMatchObject({
      state: "expired",
      withinGrace: true,
    });
    await expect(viewer.resolveArtifact("old")).resolves.toMatchObject({
      state: "expired",
      withinGrace: false,
    });
  });

  it("folder pages with nothing shared read as not-found", async () => {
    const folder: FolderRow = {
      id: "f1",
      owner: "o1",
      name: "F",
      slug: "slug-f",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const viewer = createShareViewerService({
      agentResource: async () => null,
      repo: fakeRepo(
        [artifactRow({ folderId: "f1", visibility: "private" })],
        [folder],
      ),
      artifacts: fakeArtifacts,
    });
    await expect(viewer.resolveFolder("slug-f")).resolves.toEqual({
      state: "not-found",
    });
  });
});

describe("share viewer — current version and content cap", () => {
  const row = artifactRow({ sizeBytes: 40 });
  const viewer = createShareViewerService({
    agentResource: async () => null,
    repo: fakeRepo([row]),
    artifacts: stubArtifacts({
      get: () =>
        Promise.resolve({
          key: row.storageRef,
          content: Buffer.from("x".repeat(40)),
          contentType: "text/html",
          sizeBytes: 40,
          createdAt: new Date(),
        }),
    }),
  });

  it("content refuses to buffer past maxBytes", async () => {
    await expect(viewer.content(row, 10)).resolves.toBeNull();
    await expect(viewer.content(row, 100)).resolves.toMatchObject({
      sizeBytes: 40,
    });
  });
});

describe("library service — getPreview", () => {
  async function serviceWith(row: ArtifactRow) {
    const { createArtifactLibraryService } =
      await import("../../modules/artifact-library/services/artifact-library-service.js");
    return createArtifactLibraryService({
      pageData: pageDataStub(),
      scanPage: scanPageScripts,
      ...idleAgentApiDeps(),
      sealed: notSealed,
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async () => false,
      surface: "ui",
      repo: fakeRepo([row]),
      owner: row.owner,
      shareBaseUrl: "http://share.localhost",
      artifacts: stubArtifacts({
        get: (key) =>
          Promise.resolve(
            key === row.storageRef
              ? {
                  key,
                  content: Buffer.from("# Hello <script>alert(1)</script>"),
                  contentType: row.contentType,
                  sizeBytes: 30,
                  createdAt: new Date(),
                }
              : null,
          ),
      }),
    });
  }

  it("renders a markdown artifact into a sanitizing inner document", async () => {
    const service = await serviceWith(
      artifactRow({ kind: "markdown", contentType: "text/markdown" }),
    );
    const html = (await service.getPreview("a1"))?.html;
    expect(html).toContain("DOMPurify");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("\\u003cscript>alert(1)\\u003c/script>");
  });

  it("returns null for binary artifacts and unknown ids", async () => {
    const service = await serviceWith(
      artifactRow({ kind: "binary", contentType: "image/png" }),
    );
    await expect(service.getPreview("a1")).resolves.toBeNull();
    await expect(service.getPreview("missing")).resolves.toBeNull();
  });
});

describe("library service — a sealed owner's preview", () => {
  const SOURCE =
    '<script>fetch("https://elsewhere.test")</script><p>Report</p>';

  function serviceWith(
    row: ArtifactRow,
    sealed: (ownerSub: string) => Promise<boolean>,
    opts: { source?: string; snapshotRef?: string } = {},
  ) {
    const source = opts.source ?? SOURCE;
    const pageData = pageDataStub();
    return createArtifactLibraryService({
      pageData: opts.snapshotRef
        ? {
            ...pageData,
            snapshot: async (artifact) => ({
              artifactId: artifact.id,
              version: artifact.version,
              storageRef: opts.snapshotRef!,
              pieces: [],
              takenAt: new Date(),
            }),
          }
        : pageData,
      scanPage: scanPageScripts,
      ...idleAgentApiDeps(),
      sealed,
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async () => false,
      surface: "ui",
      repo: fakeRepo([row]),
      owner: row.owner,
      shareBaseUrl: "http://share.localhost",
      artifacts: stubArtifacts({
        get: (key) =>
          Promise.resolve({
            key,
            content: Buffer.from(source),
            contentType: row.contentType,
            sizeBytes: source.length,
            createdAt: new Date(),
          }),
      }),
    });
  }

  // TEST_SCENARIO: with the owner's feature off, the preview is the very document the app showed before sealed pages existed.
  it("returns the page as before when the owner is not sealed", async () => {
    const row = artifactRow({ interactive: true, agentId: "ag1" });
    const service = serviceWith(row, notSealed);
    expect(await service.getPreview("a1")).toEqual({
      html: renderTextKindInner("html", SOURCE, {
        title: row.title,
        icon: row.icon,
        fileName: row.fileName,
        bridge: "owner",
        sealed: false,
      }),
      sealed: false,
      staticPage: false,
    });
    expect(await service.getSnapshotCheckHtml("a1")).toBe(
      renderTextKindInner("html", SOURCE, {
        title: row.title,
        icon: row.icon,
        fileName: row.fileName,
        bridge: "snapshot-check",
        sealed: false,
      }),
    );
  });

  // TEST_SCENARIO: the artifact's owner decides, read from the artifact row; the shell wraps the same page the app showed before, for the live page, the snapshot of a page whose agent is gone, and the Share dialog's snapshot check.
  it("wraps the page in the shell when the owner is sealed", async () => {
    const sealedFor = vi.fn((ownerSub: string) =>
      Promise.resolve(ownerSub === "o1"),
    );
    const row = artifactRow({ interactive: true, agentId: "ag1" });
    const service = serviceWith(row, sealedFor);
    const opts = {
      title: row.title,
      icon: row.icon,
      fileName: row.fileName,
      sealed: true,
    };
    expect(await service.getPreview("a1")).toEqual({
      html: renderSealedShell(
        renderTextKindInner("html", SOURCE, { ...opts, bridge: "owner" }),
      ),
      sealed: true,
      staticPage: false,
    });
    expect(await service.getSnapshotCheckHtml("a1")).toBe(
      renderSealedShell(
        renderTextKindInner("html", SOURCE, {
          ...opts,
          bridge: "snapshot-check",
        }),
      ),
    );
    expect(sealedFor.mock.calls).toEqual([["o1"], ["o1"]]);

    const orphan = artifactRow({ interactive: true, agentId: null });
    expect(
      await serviceWith(orphan, sealedFor, {
        snapshotRef: "snap",
      }).getPreview("a1"),
    ).toEqual({
      html: renderSealedShell(
        renderTextKindInner("html", SOURCE, { ...opts, bridge: "snapshot" }),
      ),
      sealed: true,
      staticPage: false,
    });
  });

  it("seals every text kind", async () => {
    for (const kind of ["jsx", "markdown", "code"] as const) {
      const preview = await serviceWith(artifactRow({ kind }), () =>
        Promise.resolve(true),
      ).getPreview("a1");
      expect(preview?.sealed).toBe(true);
      expect(preview?.html).toMatch(
        /^<!doctype html>\n<meta http-equiv="Content-Security-Policy"/,
      );
    }
  });

  // TEST_SCENARIO: the shell and the escaping make the document larger than the stored page, but the size limit is on the stored page, so a page just under the limit still previews. The page is mostly plain text, because escaping costs time for each `"` and `&`, and a page made only of them took seconds to preview.
  it("previews a page just under the size limit", async () => {
    const limit = 10 * 1024 * 1024;
    const escaped = '"&'.repeat(512);
    const source = `<p>${escaped}${"x".repeat(limit - 7 - escaped.length)}</p>`;
    expect(source.length).toBe(limit);
    const preview = await serviceWith(
      artifactRow({ sizeBytes: limit }),
      () => Promise.resolve(true),
      { source },
    ).getPreview("a1");
    expect(preview?.html.length).toBeGreaterThan(limit);
  });
});

describe("library service — the kind cannot move", () => {
  async function serviceOver(rows: ArtifactRow[], keys: string[] = []) {
    const { createArtifactLibraryService } =
      await import("../../modules/artifact-library/services/artifact-library-service.js");
    return createArtifactLibraryService({
      pageData: pageDataStub(),
      scanPage: scanPageScripts,
      ...idleAgentApiDeps(),
      sealed: notSealed,
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async () => false,
      surface: "ui",
      repo: {
        ...fakeRepo(rows),
        advanceVersion: (id, owner, _snapshot, patch) => {
          const row = rows.find((a) => a.id === id && a.owner === owner);
          if (!row) return Promise.resolve(null);
          Object.assign(row, patch);
          return Promise.resolve(row);
        },
      },
      owner: "o1",
      shareBaseUrl: "http://share.localhost",
      artifacts: stubArtifacts({
        put: (input) => {
          keys.push(input.key);
          return Promise.resolve();
        },
      }),
    });
  }

  it("keeps the kind when a new version's bytes sniff as something else", async () => {
    const rows = [artifactRow({ kind: "markdown", fileName: "report.md" })];
    const service = await serviceOver(rows);

    await expect(
      service.update("a1", { content: "<!DOCTYPE html><html></html>" }),
    ).resolves.toMatchObject({ kind: "markdown", version: 2 });
  });

  it("keeps the kind across a rename into an executable extension", async () => {
    const rows = [artifactRow({ kind: "markdown", fileName: "report.md" })];
    const keys: string[] = [];
    const service = await serviceOver(rows, keys);

    await expect(
      service.update("a1", {
        content: "<script>alert(1)</script>",
        fileName: "report.html",
      }),
    ).resolves.toMatchObject({ kind: "markdown", fileName: "report.html" });
    expect(keys).toHaveLength(1);
    expect(keys[0]!).toMatch(/^library\/o1\/a1\/v2-[0-9a-f]{8}\/report\.html$/);
  });

  it("renames in place without publishing a version", async () => {
    const rows = [artifactRow({ kind: "code", fileName: "loop.py" })];
    const service = await serviceOver(rows);

    await expect(
      service.update("a1", { fileName: "optimize.py" }),
    ).resolves.toMatchObject({
      fileName: "optimize.py",
      kind: "code",
      version: 1,
    });
  });
});

describe("library service — createUploadUrl", () => {
  // TEST_SCENARIO: an upload link comes with the media type to PUT the bytes with, read from the file name, so an image piece or a page is stored as what it is, and with the owner's staging reference a publish takes.
  it("names the media type to upload a file with", async () => {
    const { createArtifactLibraryService } =
      await import("../../modules/artifact-library/services/artifact-library-service.js");
    const service = createArtifactLibraryService({
      pageData: pageDataStub(),
      scanPage: scanPageScripts,
      ...idleAgentApiDeps(),
      sealed: notSealed,
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async () => false,
      surface: "other",
      repo: fakeRepo([]),
      owner: "o1",
      shareBaseUrl: "http://share.localhost",
      artifacts: stubArtifacts({
        createUploadUrl: () =>
          Promise.resolve({ url: "https://store/put", expiresSeconds: 900 }),
      }),
    });
    const png = await service.createUploadUrl("img/arch.png");
    expect(png).toMatchObject({
      url: "https://store/put",
      contentType: "image/png",
      maxBytes: 10 * 1024 * 1024,
    });
    expect(png.uploadRef).toMatch(/^library\/o1\/staging\/.+\/arch\.png$/);
    expect((await service.createUploadUrl("blob.xyz")).contentType).toBe(
      "application/octet-stream",
    );
  });
});

describe("library service — a Restricted Agent's artifact", () => {
  // TEST_SCENARIO: an API key, the Agent's own included, never makes a Restricted Agent's artifact public: the publish is refused before anything is stored. The same publish for an Agent that is not restricted is not refused for it.
  it("is not made public by a key", async () => {
    const { createArtifactLibraryService } =
      await import("../../modules/artifact-library/services/artifact-library-service.js");
    const service = createArtifactLibraryService({
      pageData: pageDataStub(),
      scanPage: scanPageScripts,
      ...idleAgentApiDeps(),
      sealed: notSealed,
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async (agentId) => agentId === "vault",
      surface: "other",
      repo: fakeRepo([]),
      owner: "o1",
      shareBaseUrl: "http://share.localhost",
      artifacts: stubArtifacts(),
    });
    const publish = (agentId: string) =>
      service.create(
        { title: "Report", content: "# hi", visibility: "public" },
        { author: "agent", agentId },
      );
    await expect(publish("vault")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(publish("builder")).rejects.not.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("library service — createAgentDownloadUrl", () => {
  async function serviceOver(
    rows: ArtifactRow[],
    opts?: {
      getVersion?: ArtifactLibraryRepository["getVersion"];
      link?: { url: string; expiresSeconds: number } | null;
      minted?: Array<{ key: string; filename: string }>;
    },
  ) {
    const { createArtifactLibraryService } =
      await import("../../modules/artifact-library/services/artifact-library-service.js");
    return createArtifactLibraryService({
      pageData: pageDataStub(),
      scanPage: scanPageScripts,
      ...idleAgentApiDeps(),
      sealed: notSealed,
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async () => false,
      surface: "ui",
      repo: {
        ...fakeRepo(rows),
        ...(opts?.getVersion ? { getVersion: opts.getVersion } : {}),
      },
      owner: "o1",
      shareBaseUrl: "http://share.localhost",
      artifacts: stubArtifacts({
        createAgentDownloadUrl: (key, filename) => {
          opts?.minted?.push({ key, filename });
          return Promise.resolve(
            opts?.link === undefined
              ? { url: "https://store/get", expiresSeconds: 900 }
              : opts.link,
          );
        },
      }),
    });
  }

  it("mints a ticket for the head version with a header-safe file name", async () => {
    const minted: Array<{ key: string; filename: string }> = [];
    const service = await serviceOver(
      [artifactRow({ fileName: 'evil"name\n.html', sizeBytes: 7 })],
      { minted },
    );
    await expect(service.createAgentDownloadUrl("a1")).resolves.toEqual({
      url: "https://store/get",
      fileName: "evilname.html",
      contentType: "text/html",
      sizeBytes: 7,
      version: 1,
      expiresSeconds: 900,
    });
    expect(minted).toEqual([
      { key: "library/o1/a1/v1/t.html", filename: "evilname.html" },
    ]);
  });

  it("resolves a past version's blob; an unknown version reads as not-found", async () => {
    const service = await serviceOver([artifactRow({ version: 2 })], {
      getVersion: (id, version) =>
        Promise.resolve(
          id === "a1" && version === 1
            ? {
                artifactId: "a1",
                version: 1,
                storageRef: "library/o1/a1/v1/old.html",
                contentType: "text/html",
                sizeBytes: 3,
                createdAt: new Date(),
                author: null,
                authorAgentId: null,
              }
            : null,
        ),
    });
    await expect(
      service.createAgentDownloadUrl("a1", 1),
    ).resolves.toMatchObject({ version: 1, sizeBytes: 3 });
    await expect(service.createAgentDownloadUrl("a1", 9)).rejects.toThrow(
      /not found/,
    );
  });

  it("fails closed when no object store is configured", async () => {
    const service = await serviceOver([artifactRow({})], { link: null });
    await expect(service.createAgentDownloadUrl("a1")).rejects.toThrow(
      /No object store is configured/,
    );
  });
});

describe("library service — owner scoping", () => {
  async function intruderServiceOver(rows: ArtifactRow[]) {
    const { createArtifactLibraryService } =
      await import("../../modules/artifact-library/services/artifact-library-service.js");
    return createArtifactLibraryService({
      pageData: pageDataStub(),
      scanPage: scanPageScripts,
      ...idleAgentApiDeps(),
      sealed: notSealed,
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async () => false,
      surface: "ui",
      repo: fakeRepo(rows),
      owner: "intruder",
      shareBaseUrl: "http://share.localhost",
      artifacts: stubArtifacts(),
    });
  }

  it("cannot read, list, or resolve another owner's artifact", async () => {
    const service = await intruderServiceOver([artifactRow({ owner: "o1" })]);
    await expect(service.get("a1")).resolves.toBeNull();
    await expect(service.list()).resolves.toEqual([]);
    await expect(service.resolveContentRef("a1")).resolves.toBeNull();
    await expect(service.getContent("a1")).resolves.toBeNull();
    await expect(service.createAgentDownloadUrl("a1")).rejects.toThrow(
      /not found/,
    );
  });

  it("cannot mutate, share, or delete another owner's artifact", async () => {
    const rows = [artifactRow({ owner: "o1" })];
    const service = await intruderServiceOver(rows);
    await expect(service.update("a1", { title: "stolen" })).rejects.toThrow();
    await expect(
      service.setSharing("a1", { visibility: "public" }),
    ).rejects.toThrow();
    await expect(service.delete("a1")).rejects.toThrow();
    await expect(service.listVersions("a1")).rejects.toThrow();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.title).toBe("T");
    expect(rows[0]!.visibility).toBe("public");
  });
});

describe("library service — an agent sees only what it published (#6181)", () => {
  const folder = (id: string): FolderRow => ({
    id,
    owner: "o1",
    name: id,
    slug: `slug-${id}`,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  function library() {
    return [
      artifactRow({ id: "mine", agentId: "agent-a", folderId: "f-mine" }),
      artifactRow({
        id: "sibling",
        slug: "slug-s",
        agentId: "agent-b",
        visibility: "private",
        folderId: "f-mixed",
      }),
      artifactRow({
        id: "upload",
        slug: "slug-u",
        agentId: null,
        visibility: "private",
        folderId: "f-mixed",
      }),
    ];
  }

  async function serviceFor(
    rows: ArtifactRow[],
    folders: FolderRow[],
    scope?:
      | { kind: "agent"; agentId: string }
      | { kind: "agents"; agentIds: readonly string[] },
  ) {
    const { createArtifactLibraryService } =
      await import("../../modules/artifact-library/services/artifact-library-service.js");
    return createArtifactLibraryService({
      pageData: pageDataStub(),
      scanPage: scanPageScripts,
      ...idleAgentApiDeps(),
      sealed: notSealed,
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async () => false,
      surface: scope ? "mcp" : "ui",
      repo: fakeRepo(rows, folders),
      owner: "o1",
      ...(scope ? { scope } : {}),
      shareBaseUrl: "http://share.localhost",
      artifacts: stubArtifacts(),
    });
  }

  const agentA = { kind: "agent", agentId: "agent-a" } as const;

  it("lists only the agent's own artifacts, whatever filter it asks for", async () => {
    const service = await serviceFor(library(), [], agentA);
    expect((await service.list()).map((a) => a.id)).toEqual(["mine"]);
    await expect(service.list({ agentId: "agent-b" })).resolves.toEqual([]);
  });

  // TEST_SCENARIO: a caller bound to several Agents, such as an API key bound to two, reads their artifacts and no one else's: both agents' artifacts list, a filter naming another agent lists nothing, the owner's upload is out of reach, and folders, which hold one agent's or the owner's artifacts, are refused.
  it("reads the artifacts of several agents it is scoped to, and no one else's", async () => {
    const service = await serviceFor(library(), [], {
      kind: "agents",
      agentIds: ["agent-a", "agent-b"],
    });
    expect((await service.list()).map((a) => a.id).sort()).toEqual([
      "mine",
      "sibling",
    ]);
    expect(
      (await service.list({ agentId: "agent-b" })).map((a) => a.id),
    ).toEqual(["sibling"]);
    await expect(service.list({ agentId: "agent-c" })).resolves.toEqual([]);
    await expect(service.get("upload")).resolves.toBeNull();
    await expect(service.resolveContentRef("upload")).resolves.toBeNull();
    await expect(service.listFolders()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("cannot read a sibling agent's artifact or the owner's upload", async () => {
    const service = await serviceFor(library(), [], agentA);
    for (const id of ["sibling", "upload"]) {
      await expect(service.get(id)).resolves.toBeNull();
      await expect(service.getContent(id)).resolves.toBeNull();
      await expect(service.resolveContentRef(id)).resolves.toBeNull();
      await expect(service.createAgentDownloadUrl(id)).rejects.toThrow(
        /not found/,
      );
      await expect(service.listVersions(id)).rejects.toThrow(/not found/);
    }
  });

  it("cannot change, publish, or delete a sibling agent's artifact", async () => {
    const rows = library();
    const service = await serviceFor(rows, [], agentA);
    await expect(service.update("sibling", { title: "taken" })).rejects.toThrow(
      /not found/,
    );
    await expect(
      service.setSharing("sibling", { visibility: "public" }),
    ).rejects.toThrow(/not found/);
    await expect(service.delete("sibling")).rejects.toThrow(/not found/);
    const sibling = rows.find((r) => r.id === "sibling")!;
    expect(sibling.title).toBe("T");
    expect(sibling.visibility).toBe("private");
    expect(rows).toHaveLength(3);
  });

  it("still manages its own artifacts", async () => {
    const rows = library();
    const service = await serviceFor(rows, [], agentA);
    await expect(
      service.setSharing("mine", { visibility: "private" }),
    ).resolves.toMatchObject({ id: "mine", visibility: "private" });
    await service.delete("mine");
    expect(rows.map((r) => r.id)).toEqual(["sibling", "upload"]);
  });

  it("sees every folder, counting only its own artifacts in each", async () => {
    const service = await serviceFor(
      library(),
      [folder("f-mine"), folder("f-mixed")],
      agentA,
    );
    const counts = Object.fromEntries(
      (await service.listFolders()).map((f) => [f.id, f.artifactCount]),
    );
    expect(counts).toEqual({ "f-mine": 1, "f-mixed": 0 });
  });

  it("cannot rename or delete a folder that holds artifacts it did not publish", async () => {
    const folders = [folder("f-mine"), folder("f-mixed")];
    const service = await serviceFor(library(), folders, agentA);
    await expect(
      service.updateFolder("f-mixed", { name: "renamed" }),
    ).rejects.toThrow(/did not publish/);
    await expect(service.deleteFolder("f-mixed")).rejects.toThrow(
      /did not publish/,
    );
    await expect(
      service.updateFolder("f-mine", { name: "renamed" }),
    ).resolves.toMatchObject({ id: "f-mine", name: "renamed" });
    await service.deleteFolder("f-mine");
    expect(folders.map((f) => f.id)).toEqual(["f-mixed"]);
  });

  it("leaves the owner's own library whole", async () => {
    const service = await serviceFor(library(), [
      folder("f-mine"),
      folder("f-mixed"),
    ]);
    expect((await service.list()).map((a) => a.id)).toEqual([
      "mine",
      "sibling",
      "upload",
    ]);
    await expect(service.get("upload")).resolves.toMatchObject({
      id: "upload",
    });
    const counts = Object.fromEntries(
      (await service.listFolders()).map((f) => [f.id, f.artifactCount]),
    );
    expect(counts).toEqual({ "f-mine": 1, "f-mixed": 2 });
  });
});

describe("library service — a request reaches only the artifacts of the Agents it was allowed (#7115)", () => {
  async function libraryFor(agentIds: "*" | readonly string[]) {
    const { createArtifactLibraryService } =
      await import("../../modules/artifact-library/services/artifact-library-service.js");
    return createArtifactLibraryService({
      pageData: pageDataStub(),
      scanPage: scanPageScripts,
      ...idleAgentApiDeps(),
      sealed: notSealed,
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async () => false,
      surface: "ui",
      repo: fakeRepo([
        artifactRow({ id: "mine", agentId: "agent-a" }),
        artifactRow({ id: "sibling", slug: "slug-s", agentId: "agent-b" }),
        artifactRow({ id: "upload", slug: "slug-u", agentId: null }),
      ]),
      owner: "o1",
      scope: artifactScopeOf(agentIds),
      shareBaseUrl: "http://share.localhost",
      artifacts: stubArtifacts(),
    });
  }

  // TEST_SCENARIO: An editor's request was allowed one Shared Agent, in the owner's account. Its library lists only what that Agent published, whatever filter it sends, and an id of the owner's other Agent's artifact or of an upload finds nothing.
  it("holds only what the one Agent published", async () => {
    const service = await libraryFor(["agent-a"]);
    expect((await service.list()).map((a) => a.id)).toEqual(["mine"]);
    expect(
      (await service.list({ agentId: "agent-a" })).map((a) => a.id),
    ).toEqual(["mine"]);
    await expect(service.list({ agentId: "agent-b" })).resolves.toEqual([]);
    await expect(service.get("mine")).resolves.toMatchObject({ id: "mine" });
    for (const id of ["sibling", "upload"]) {
      await expect(service.get(id)).resolves.toBeNull();
      await expect(service.getContent(id)).resolves.toBeNull();
    }
  });

  // TEST_SCENARIO: A request allowed two Agents holds the artifacts of both, and still no upload of the owner's own.
  it("holds the artifacts of each Agent allowed, and no upload", async () => {
    const service = await libraryFor(["agent-a", "agent-b"]);
    expect((await service.list()).map((a) => a.id)).toEqual([
      "mine",
      "sibling",
    ]);
  });

  // TEST_SCENARIO: The owner's request reaches every Agent of the account, so it keeps the whole library, uploads included.
  it("leaves the owner's library whole", async () => {
    const service = await libraryFor("*");
    expect((await service.list()).map((a) => a.id)).toEqual([
      "mine",
      "sibling",
      "upload",
    ]);
  });
});

describe("expiry sweeper", () => {
  async function sweeperOver(
    rows: ArtifactRow[],
    versions: Record<string, string[]> = {},
  ) {
    const { createArtifactExpirySweeper } =
      await import("../../modules/artifact-library/services/expiry-sweeper.js");
    const deletedBlobs: string[] = [];
    const repo: ArtifactLibraryRepository = {
      ...fakeRepo(rows),
      deleteArtifactWithVersions: (id, owner) => {
        const index = rows.findIndex((a) => a.id === id && a.owner === owner);
        if (index === -1) return Promise.resolve(null);
        const [artifact] = rows.splice(index, 1);
        return Promise.resolve({
          artifact: artifact!,
          versions: (versions[id] ?? []).map((storageRef, i) => ({
            artifactId: id,
            version: i + 1,
            storageRef,
            contentType: "text/html",
            sizeBytes: 1,
            createdAt: new Date(),
            author: null,
            authorAgentId: null,
          })),
          dataRefs: [],
        });
      },
    };
    const sweeper = createArtifactExpirySweeper({
      repo,
      artifacts: stubArtifacts({
        delete: (key) => {
          deletedBlobs.push(key);
          return Promise.resolve();
        },
      }),
      batchSize: 10,
    });
    return { sweeper, deletedBlobs, rows };
  }

  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

  it("hard-deletes artifacts past the grace window — private ones too", async () => {
    const { sweeper, rows } = await sweeperOver([
      artifactRow({ id: "pub", slug: "s1", expiresAt: daysAgo(10) }),
      artifactRow({
        id: "priv",
        slug: "s2",
        visibility: "private",
        expiresAt: daysAgo(10),
      }),
      artifactRow({ id: "grace", slug: "s3", expiresAt: daysAgo(2) }),
      artifactRow({ id: "keep", slug: "s4", expiresAt: null }),
    ]);
    await expect(sweeper.tick()).resolves.toBe(2);
    expect(rows.map((r) => r.id).sort()).toEqual(["grace", "keep"]);
  });

  it("cleans the head blob and every version blob", async () => {
    const { sweeper, deletedBlobs } = await sweeperOver(
      [artifactRow({ id: "a1", expiresAt: daysAgo(10) })],
      { a1: ["library/o1/a1/v0/old.html"] },
    );
    await sweeper.tick();
    expect(deletedBlobs.sort()).toEqual([
      "library/o1/a1/v0/old.html",
      "library/o1/a1/v1/t.html",
    ]);
  });
});

describe("restricted sharing permissions", () => {
  async function serviceFor(
    surface: import("../../modules/artifact-library/services/artifact-library-service.js").ArtifactSurface,
    repo: ArtifactLibraryRepository,
  ) {
    const { createArtifactLibraryService } =
      await import("../../modules/artifact-library/services/artifact-library-service.js");
    return createArtifactLibraryService({
      pageData: pageDataStub(),
      scanPage: scanPageScripts,
      ...idleAgentApiDeps(),
      sealed: notSealed,
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async () => false,
      surface,
      repo,
      owner: "o1",
      shareBaseUrl: "https://share.example.com",
      artifacts: stubArtifacts({}),
    });
  }

  it("normalizes and deduplicates emails on direct service writes", async () => {
    const row = artifactRow({});
    const repo = fakeRepo([row]);
    const service = await serviceFor("ui", repo);
    const saved = await service.setSharing(row.id, {
      visibility: "restricted",
      viewers: [" Alice@Example.com ", "alice@example.com"],
    });
    expect(saved.viewers).toEqual(["alice@example.com"]);
    const viewer = createShareViewerService({
      agentResource: async () => null,
      repo,
      artifacts: stubArtifacts({}),
    });
    await expect(
      viewer.canView(row, {
        sub: "viewer",
        email: "ALICE@example.com",
        emailVerified: true,
        createdAt: Date.now(),
      }),
    ).resolves.toBe("allow");
  });

  it.each(["system", "other"] as const)(
    "refuses restricted sharing from %s",
    async (surface) => {
      const row = artifactRow({ visibility: "public" });
      const service = await serviceFor(surface, fakeRepo([row]));
      await expect(
        service.setSharing(row.id, { visibility: "restricted" }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        service.setSharing(row.id, { viewers: ["viewer@example.com"] }),
      ).rejects.toThrow(/after `dam login`; an API key cannot set it/);
      row.visibility = "restricted";
      await expect(
        service.setSharing(row.id, { visibility: "public" }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(row.visibility).toBe("restricted");
    },
  );

  it("checks the row locked for writing when the owner restricts it concurrently", async () => {
    const row = artifactRow({ visibility: "public" });
    const repo = fakeRepo([row]);
    const service = await serviceFor("other", {
      ...repo,
      updateSharing: (...args) => {
        row.visibility = "restricted";
        return repo.updateSharing(...args);
      },
    });
    await expect(
      service.setSharing(row.id, { visibility: "public" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(row.visibility).toBe("restricted");
  });

  it.each(["mcp", "cli"] as const)(
    "lets %s share with named people and change who is on the list",
    async (surface) => {
      const row = artifactRow({ visibility: "private" });
      const service = await serviceFor(surface, fakeRepo([row]));
      await expect(
        service.setSharing(row.id, {
          visibility: "restricted",
          addViewers: [" Ada@Example.com ", "bob@example.com"],
        }),
      ).resolves.toMatchObject({
        visibility: "restricted",
        viewers: ["ada@example.com", "bob@example.com"],
        shareUrl: "https://share.example.com/a/slug-a",
      });
      await expect(
        service.setSharing(row.id, {
          addViewers: ["cy@example.com", "ada@example.com"],
          removeViewers: ["BOB@example.com"],
        }),
      ).resolves.toMatchObject({
        visibility: "restricted",
        viewers: ["ada@example.com", "cy@example.com"],
      });
      await expect(service.get(row.id)).resolves.toMatchObject({
        viewers: ["ada@example.com", "cy@example.com"],
      });
    },
  );

  // TEST_SCENARIO: a restricted artifact stays restricted off the owner's Share dialog: an agent or the CLI changes its viewers, but is refused making it public, making it private, or making it private while dropping every viewer, so no two-step sequence reaches a public link.
  it.each(["mcp", "cli"] as const)(
    "keeps %s from moving a restricted artifact off restricted",
    async (surface) => {
      const row = artifactRow({ visibility: "restricted" });
      const repo = fakeRepo([row]);
      const service = await serviceFor(surface, repo);
      await service.setSharing(row.id, { addViewers: ["ada@example.com"] });
      for (const change of [
        { visibility: "public" as const },
        { visibility: "private" as const },
        { visibility: "private" as const, viewers: [] },
        { visibility: "private" as const, removeViewers: ["ada@example.com"] },
      ]) {
        await expect(service.setSharing(row.id, change)).rejects.toThrow(
          /Only the owner makes it private or opens it to anyone with the link/,
        );
        expect(row.visibility).toBe("restricted");
      }
      await expect(
        service.setSharing(row.id, { removeViewers: ["ada@example.com"] }),
      ).resolves.toMatchObject({ visibility: "restricted", viewers: [] });
      await expect(
        service.setSharing(row.id, { visibility: "public" }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(row.visibility).toBe("restricted");
    },
  );

  // TEST_SCENARIO: a private artifact the owner left with its viewer list keeps that restriction: an agent or the CLI can restrict it again but cannot clear the list and then make it public, and an API key cannot make it public either.
  it.each(["mcp", "cli", "other", "system"] as const)(
    "keeps %s from making public a private artifact that keeps its viewers",
    async (surface) => {
      const row = artifactRow({ visibility: "restricted" });
      const repo = fakeRepo([row]);
      const owner = await serviceFor("ui", repo);
      await owner.setSharing(row.id, { viewers: ["ada@example.com"] });
      await owner.setSharing(row.id, { visibility: "private" });
      const service = await serviceFor(surface, repo);
      await expect(
        service.setSharing(row.id, { visibility: "public" }),
      ).rejects.toThrow(/keeps its list of named viewers while private/);
      expect(row.visibility).toBe("private");
      if (surface === "mcp" || surface === "cli") {
        await expect(
          service.setSharing(row.id, { viewers: [] }),
        ).rejects.toThrow(/Only the owner clears that list/);
        await expect(
          service.setSharing(row.id, { removeViewers: ["ada@example.com"] }),
        ).rejects.toThrow(/Only the owner clears that list/);
        await expect(service.get(row.id)).resolves.toMatchObject({
          viewers: ["ada@example.com"],
        });
        await expect(
          service.setSharing(row.id, { visibility: "restricted" }),
        ).resolves.toMatchObject({ visibility: "restricted" });
      }
    },
  );

  it("refuses a viewer change that is not one list or one set of edits", async () => {
    const row = artifactRow({ visibility: "restricted" });
    const service = await serviceFor("mcp", fakeRepo([row]));
    await expect(
      service.setSharing(row.id, {
        viewers: ["ada@example.com"],
        addViewers: ["bob@example.com"],
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      service.setSharing(row.id, {
        addViewers: ["ada@example.com"],
        removeViewers: ["Ada@example.com"],
      }),
    ).rejects.toThrow(/both added and removed/);
  });

  it("refuses edits that grow the list past its cap", async () => {
    const { VIEWER_ALLOWLIST_MAX } = await import("api-server-api");
    const row = artifactRow({ visibility: "restricted" });
    const service = await serviceFor("mcp", fakeRepo([row]));
    const people = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => `p${from + i}@example.com`);
    await service.setSharing(row.id, {
      addViewers: people(0, VIEWER_ALLOWLIST_MAX),
    });
    await expect(
      service.setSharing(row.id, {
        addViewers: people(VIEWER_ALLOWLIST_MAX, 1),
      }),
    ).rejects.toThrow(`at most ${VIEWER_ALLOWLIST_MAX} viewers`);
  });

  it("keeps private and public sharing available to agents", async () => {
    const row = artifactRow({ visibility: "private" });
    const service = await serviceFor("mcp", fakeRepo([row]));
    await expect(
      service.setSharing(row.id, { visibility: "public" }),
    ).resolves.toMatchObject({ visibility: "public" });
    await expect(
      service.setSharing(row.id, { visibility: "private" }),
    ).resolves.toMatchObject({ visibility: "private" });
  });
});

describe("library service — interactive is settled at create", () => {
  async function serviceOver(rows: ArtifactRow[]) {
    const { createArtifactLibraryService } =
      await import("../../modules/artifact-library/services/artifact-library-service.js");
    return createArtifactLibraryService({
      pageData: pageDataStub(),
      scanPage: scanPageScripts,
      ...idleAgentApiDeps(),
      sealed: notSealed,
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async () => false,
      surface: "ui",
      repo: {
        ...fakeRepo(rows),
        insertArtifact: (row) => {
          const stored: ArtifactRow = {
            ...row,
            viewCount: 0,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          rows.push(stored);
          return Promise.resolve(stored);
        },
        advanceVersion: (id, owner, _snapshot, patch) => {
          const row = rows.find((a) => a.id === id && a.owner === owner);
          if (!row) return Promise.resolve(null);
          Object.assign(row, patch);
          return Promise.resolve(row);
        },
      },
      owner: "o1",
      shareBaseUrl: "http://share.localhost",
      artifacts: stubArtifacts({ put: () => Promise.resolve() }),
    });
  }

  it("stores the flag on a page that can run", async () => {
    const service = await serviceOver([]);
    await expect(
      service.create({
        title: "Live dashboard",
        content: "<!DOCTYPE html><html></html>",
        interactive: true,
      }),
    ).resolves.toMatchObject({ kind: "html", interactive: true });
  });

  it("defaults to a plain artifact when the flag is absent", async () => {
    const service = await serviceOver([]);
    await expect(
      service.create({
        title: "Report",
        content: "<!DOCTYPE html><html></html>",
      }),
    ).resolves.toMatchObject({ interactive: false });
  });

  it("refuses a kind that cannot run", async () => {
    const service = await serviceOver([]);
    await expect(
      service.create({
        title: "Notes",
        content: "# notes",
        fileName: "notes.md",
        interactive: true,
      }),
    ).rejects.toThrow(/markdown/);
  });

  it("refuses to publish an interactive page straight to public", async () => {
    const service = await serviceOver([]);
    await expect(
      service.create({
        title: "Live dashboard",
        content: "<!DOCTYPE html><html></html>",
        interactive: true,
        visibility: "public",
      }),
    ).rejects.toThrow(/cannot be public/);
  });

  it("keeps the flag across a new version", async () => {
    const rows = [artifactRow({ interactive: true, visibility: "private" })];
    const service = await serviceOver(rows);
    await expect(
      service.update("a1", { content: "<!DOCTYPE html><html>v2</html>" }),
    ).resolves.toMatchObject({ interactive: true, version: 2 });
  });
});

describe("library service — only the owner makes an interactive artifact public", () => {
  async function serviceOver(
    rows: ArtifactRow[],
    surface: import("../../modules/artifact-library/services/artifact-library-service.js").ArtifactSurface = "ui",
    repo: ArtifactLibraryRepository = fakeRepo(rows),
  ) {
    const { createArtifactLibraryService } =
      await import("../../modules/artifact-library/services/artifact-library-service.js");
    return createArtifactLibraryService({
      pageData: pageDataStub(),
      scanPage: scanPageScripts,
      ...idleAgentApiDeps(),
      sealed: notSealed,
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async () => false,
      surface,
      repo,
      owner: "o1",
      shareBaseUrl: "http://share.localhost",
      artifacts: stubArtifacts(),
    });
  }

  /**
   * TEST_SCENARIO: The owner makes an interactive page public in the Share
   * dialog. The public link then serves a snapshot of the page, so the
   * share takes one at once and the link never shows stale content.
   */
  it.each(["private", "restricted"] as const)(
    "lets the owner make it public from %s and takes a snapshot",
    async (visibility) => {
      const rows = [artifactRow({ interactive: true, visibility })];
      const snapshotNow = vi.fn(() => Promise.resolve(null));
      const { createArtifactLibraryService } =
        await import("../../modules/artifact-library/services/artifact-library-service.js");
      const service = createArtifactLibraryService({
        pageData: { ...pageDataStub(), snapshotNow },
        scanPage: scanPageScripts,
        ...idleAgentApiDeps(),
        sealed: notSealed,
        describeAgent: async () => null,
        agentResource: async () => null,
        isRestrictedAgent: async () => false,
        surface: "ui",
        repo: fakeRepo(rows),
        owner: "o1",
        shareBaseUrl: "http://share.localhost",
        artifacts: stubArtifacts(),
      });
      await expect(
        service.setSharing("a1", { visibility: "public" }),
      ).resolves.toMatchObject({ visibility: "public" });
      expect(snapshotNow).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["mcp", "cli"] as const)(
    "keeps %s from making it public",
    async (surface) => {
      const rows = [artifactRow({ interactive: true, visibility: "private" })];
      const service = await serviceOver(rows, surface);
      await expect(
        service.setSharing("a1", { visibility: "public" }),
      ).rejects.toThrow(/in the app's Share dialog/);
      expect(rows[0]!.visibility).toBe("private");
    },
  );

  it("lets the owner share it with named viewers in the app", async () => {
    const rows = [artifactRow({ interactive: true, visibility: "private" })];
    const service = await serviceOver(rows);
    await expect(
      service.setSharing("a1", {
        visibility: "restricted",
        viewers: ["Viewer@Example.com"],
      }),
    ).resolves.toMatchObject({
      visibility: "restricted",
      interactive: true,
      viewers: ["viewer@example.com"],
      shareUrl: "http://share.localhost/a/slug-a",
    });
  });

  it.each(["mcp", "cli"] as const)(
    "keeps %s from widening who can prompt the agent through the page",
    async (surface) => {
      const rows = [artifactRow({ interactive: true, visibility: "private" })];
      const service = await serviceOver(rows, surface);
      await expect(
        service.setSharing("a1", { visibility: "restricted" }),
      ).rejects.toThrow(/in the app's Share dialog/);
      expect(rows[0]!.visibility).toBe("private");
      rows[0]!.visibility = "restricted";
      await expect(
        service.setSharing("a1", { addViewers: ["ada@example.com"] }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(service.get("a1")).resolves.toMatchObject({ viewers: [] });
    },
  );

  it.each(["mcp", "cli"] as const)(
    "lets %s narrow who can open the page",
    async (surface) => {
      const rows = [artifactRow({ interactive: true, visibility: "private" })];
      const repo = fakeRepo(rows);
      const owner = await serviceOver(rows, "ui", repo);
      await owner.setSharing("a1", {
        visibility: "restricted",
        viewers: ["ada@example.com", "bob@example.com"],
      });
      const service = await serviceOver(rows, surface, repo);
      await expect(
        service.setSharing("a1", {
          visibility: "restricted",
          removeViewers: ["bob@example.com"],
        }),
      ).resolves.toMatchObject({
        visibility: "restricted",
        viewers: ["ada@example.com"],
      });
      await expect(
        service.setSharing("a1", { visibility: "private" }),
      ).rejects.toThrow(/Only the owner makes it private or opens it/);
      expect(rows[0]!.visibility).toBe("restricted");
    },
  );

  it("still lets the owner set a deletion date", async () => {
    const rows = [artifactRow({ interactive: true, visibility: "private" })];
    const service = await serviceOver(rows);
    await expect(
      service.setSharing("a1", { expiresInHours: 24 }),
    ).resolves.toMatchObject({ visibility: "private", interactive: true });
    expect(rows[0]!.expiresAt).toBeInstanceOf(Date);
  });

  it("leaves a plain artifact shareable", async () => {
    const rows = [artifactRow({ visibility: "private" })];
    const service = await serviceOver(rows);
    await expect(
      service.setSharing("a1", { visibility: "public" }),
    ).resolves.toMatchObject({
      visibility: "public",
      shareUrl: "http://share.localhost/a/slug-a",
    });
  });
});

describe("library service — a version records only a Session its own Agent holds", () => {
  async function serviceOver(
    rows: ArtifactRow[],
    held: readonly string[],
    attributed: unknown[],
  ) {
    const { createArtifactLibraryService } =
      await import("../../modules/artifact-library/services/artifact-library-service.js");
    const asked: string[] = [];
    const service = createArtifactLibraryService({
      pageData: pageDataStub(),
      scanPage: scanPageScripts,
      ...idleAgentApiDeps(),
      sealed: notSealed,
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async () => false,
      surface: "cli",
      repo: {
        ...fakeRepo(rows),
        insertArtifact: (row) => {
          const stored: ArtifactRow = {
            ...row,
            viewCount: 0,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          rows.push(stored);
          return Promise.resolve(stored);
        },
        advanceVersion: (id, owner, _snapshot, patch) => {
          const row = rows.find((a) => a.id === id && a.owner === owner);
          if (!row) return Promise.resolve(null);
          Object.assign(row, patch);
          return Promise.resolve(row);
        },
        attributeVersion: (row) => {
          attributed.push(row);
          return Promise.resolve(true);
        },
      },
      owner: "o1",
      shareBaseUrl: "http://share.localhost",
      artifacts: stubArtifacts({ put: () => Promise.resolve() }),
      sessionHeld: (agentId, sessionId) => {
        asked.push(`${agentId}/${sessionId}`);
        return Promise.resolve(held.includes(`${agentId}/${sessionId}`));
      },
    });
    return { service, asked };
  }

  // TEST_SCENARIO: a publish names the Session it came from; the version records it only when the artifact's own Agent holds that Session, and a Session the Agent does not hold leaves the version unattributed while the publish itself succeeds.
  it("ties a new artifact's first version to a Session its Agent holds, and drops one it does not", async () => {
    const attributed: unknown[] = [];
    const { service, asked } = await serviceOver(
      [],
      ["agent-a/s-held"],
      attributed,
    );
    const agent = { author: "agent" as const, agentId: "agent-a" };

    const held = await service.create(
      { title: "Report", content: "# r", sessionId: "s-held" },
      agent,
    );
    const foreign = await service.create(
      { title: "Other", content: "# o", sessionId: "s-of-another-agent" },
      agent,
    );

    expect(foreign).toMatchObject({ version: 1, agentId: "agent-a" });
    expect(asked).toEqual(["agent-a/s-held", "agent-a/s-of-another-agent"]);
    expect(attributed).toEqual([
      { artifactId: held.id, version: 1, owner: "o1", sessionId: "s-held" },
    ]);
  });

  // TEST_SCENARIO: only a call that publishes a version records a Session: a new version is tied to it, a metadata change is not, and an owner's own upload, which belongs to no Agent, asks no runtime at all.
  it("records the Session of a new version only, and never for an artifact of no Agent", async () => {
    const rows = [
      artifactRow({ id: "a1", agentId: "agent-a", kind: "markdown" }),
      artifactRow({ id: "a2", agentId: null, kind: "markdown", slug: "s2" }),
    ];
    const attributed: unknown[] = [];
    const { service, asked } = await serviceOver(
      rows,
      ["agent-a/s-held"],
      attributed,
    );

    await service.update("a1", { content: "# v2", sessionId: "s-held" });
    await service.update("a1", { title: "Renamed", sessionId: "s-held" });
    await service.update("a2", { content: "# v2", sessionId: "s-held" });

    expect(asked).toEqual(["agent-a/s-held"]);
    expect(attributed).toEqual([
      { artifactId: "a1", version: 2, owner: "o1", sessionId: "s-held" },
    ]);
  });

  // TEST_SCENARIO: a publish without a Session asks no runtime and records nothing.
  it("records nothing when the publish names no Session", async () => {
    const attributed: unknown[] = [];
    const { service, asked } = await serviceOver(
      [],
      ["agent-a/s-held"],
      attributed,
    );
    await service.create(
      { title: "Report", content: "# r" },
      { author: "agent", agentId: "agent-a" },
    );
    expect(asked).toEqual([]);
    expect(attributed).toEqual([]);
  });
});
