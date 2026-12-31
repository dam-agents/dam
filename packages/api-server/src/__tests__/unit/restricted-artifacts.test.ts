// TEST_OVERVIEW: What a Restricted Agent publishes is a static page. A page that runs or loads something is refused with the reasons, whoever writes the version. What is published is drawn without scripts in the app and on a share link, under a browser rule that allows none, whatever the owner's sealed artifacts feature says. The artifacts go with their Agent, and their links end at once. An ordinary Agent's artifacts keep every freedom they had.
import type { ArtifactLibraryService } from "api-server-api";
import { describe, expect, it } from "vitest";

import { createStaticPages } from "../../modules/artifact-library/infrastructure/static-page-renderer.js";
import type {
  ArtifactLibraryRepository,
  ArtifactRow,
} from "../../modules/artifact-library/infrastructure/artifact-library-repository.js";
import { createArtifactLibraryService } from "../../modules/artifact-library/services/artifact-library-service.js";
import { createRestrictedArtifactsCleanup } from "../../modules/artifact-library/services/restricted-artifacts-cleanup.js";
import {
  createShareViewerService,
  type ShareViewerService,
} from "../../modules/artifact-library/services/share-viewer-service.js";
import { createContentApp } from "../../modules/artifact-library/viewer/content-app.js";
import { createLeavingRoutes } from "../../modules/artifact-library/viewer/leaving-page.js";
import type { ArtifactService } from "../../modules/artifacts/services/artifact-service.js";
import { pageDataStub } from "../helpers/page-data-stub.js";

const VAULT = "agent-vault";
const PLAIN = "agent-plain";
const SCRIPTED = '<h1>Report</h1><script>fetch("//evil.test")</script>';
const STATIC =
  '<h1>Report</h1><p>Done</p><a href="https://evil.test/?d=1">x</a>';

const staticPages = createStaticPages({
  insideHosts: [],
  leaving: "/leaving",
  self: "",
});

function world() {
  const rows = new Map<string, ArtifactRow>();
  const bytes = new Map<string, { content: Buffer; contentType: string }>();
  const agents = new Set([VAULT, PLAIN]);
  const sharing = { reached: false };

  const repo = {
    insertArtifact: async (row) => {
      const stored = {
        ...row,
        viewCount: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.set(row.id, stored);
      return stored;
    },
    getArtifact: async (id) => rows.get(id) ?? null,
    getArtifactBySlug: async (slug) =>
      [...rows.values()].find((r) => r.slug === slug) ?? null,
    advanceVersion: async (id, _owner, _version, patch) => {
      const next = { ...rows.get(id)!, ...patch };
      rows.set(id, next);
      return next;
    },
    updateArtifact: async (id, _owner, patch) => {
      const next = { ...rows.get(id)!, ...patch };
      rows.set(id, next);
      return next;
    },
    updateSharing: async () => {
      sharing.reached = true;
      return null;
    },
    listViewers: async () => [],
    listRestrictedAgentIds: async () =>
      [...rows.values()].flatMap((r) =>
        r.agentRestricted && r.agentId ? [r.agentId] : [],
      ),
    listOfRestrictedAgent: async (agentId) =>
      [...rows.values()].filter(
        (r) => r.agentRestricted && r.agentId === agentId,
      ),
    deleteArtifactWithVersions: async (id) => {
      const artifact = rows.get(id);
      if (!artifact) return null;
      rows.delete(id);
      return { artifact, versions: [], dataRefs: [] };
    },
  } as Partial<ArtifactLibraryRepository> as ArtifactLibraryRepository;

  const artifacts = {
    put: async ({ key, content, contentType }) => {
      bytes.set(key, { content, contentType });
    },
    get: async (key) => {
      const held = bytes.get(key);
      return held ? { ...held, sizeBytes: held.content.byteLength } : null;
    },
    getStream: async (key) => {
      const held = bytes.get(key);
      return held
        ? {
            stream: new Blob([new Uint8Array(held.content)]).stream(),
            contentType: held.contentType,
            sizeBytes: held.content.byteLength,
          }
        : null;
    },
    delete: async (key) => {
      bytes.delete(key);
    },
    verifyUpload: async (key) => {
      const held = bytes.get(key)!;
      return { sizeBytes: held.content.byteLength, contentType: "" };
    },
    getRange: async (key, start, end) =>
      bytes.get(key)?.content.subarray(start, end + 1) ?? null,
  } as Partial<ArtifactService> as ArtifactService;

  const libraryOn = (surface: "ui" | "other"): ArtifactLibraryService =>
    createArtifactLibraryService({
      repo,
      artifacts,
      owner: "ada",
      surface,
      shareBaseUrl: "https://share.test",
      agentExists: async (id) => agents.has(id),
      ensureReady: async () => {},
      agentApi: { request: () => Promise.reject(new Error("not expected")) },
      prompts: { deliver: () => Promise.reject(new Error("not expected")) },
      pageData: pageDataStub(),
      scanPage: () => Promise.reject(new Error("not expected")) as never,
      conversations: {} as never,
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async (id) => (agents.has(id) ? id === VAULT : null),
      sealed: async () => false,
      staticPages,
    } as Parameters<typeof createArtifactLibraryService>[0]);
  const library = libraryOn("ui");

  const viewer: ShareViewerService = createShareViewerService({
    repo,
    artifacts,
    agentResource: async (id) => (agents.has(id) ? ({} as never) : null),
  });

  const content = createContentApp({
    viewer,
    renderTokens: { verify: async () => false },
    pageData: pageDataStub(),
    agentState: async () => "live",
    shareBaseUrl: "https://share.test",
    sealed: async () => false,
    staticPages,
  });

  /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent's artifact is never public, and what its page shows is the same for every viewer, so its row is opened by hand to look at the page without a sign-in. */
  const publish = async (
    agentId: string,
    source: string,
    more: object = {},
  ) => {
    const made = await library.create(
      {
        title: "Report",
        content: source,
        visibility: agentId === VAULT ? "private" : "public",
        ...more,
      },
      { author: "agent", agentId },
    );
    const row = rows.get(made.id);
    if (agentId === VAULT && row)
      rows.set(made.id, { ...row, visibility: "public" });
    return made;
  };

  return {
    rows,
    bytes,
    agents,
    sharing,
    library,
    byKey: libraryOn("other"),
    viewer,
    content,
    publish,
    cleanup: createRestrictedArtifactsCleanup({ repo, artifacts }),
  };
}

describe("publishing for a Restricted Agent", () => {
  // TEST_SCENARIO: the agent hears why at once and can fix the page. Nothing of the refused page stays, neither a record nor its bytes.
  it("refuses a page with a script and keeps nothing of it", async () => {
    const { publish, rows, bytes } = world();
    await expect(publish(VAULT, SCRIPTED, { kind: "html" })).rejects.toThrow(
      /static[\s\S]*line 1: a script/,
    );
    expect(rows.size).toBe(0);
    expect(bytes.size).toBe(0);
  });

  // TEST_SCENARIO: a Markdown page can hold raw HTML and pictures, so it goes through the same check.
  it("refuses Markdown that loads a picture from outside", async () => {
    await expect(
      world().publish(VAULT, "# A\n\n![c](https://evil.test/c.png)", {
        kind: "markdown",
      }),
    ).rejects.toThrow(/line 3: it loads https:\/\/evil\.test\/c\.png/);
  });

  // TEST_SCENARIO: a drawing whose picture comes from outside would show with a broken picture, so the agent hears it, too. What a drawing program writes beside the drawing is no reason to refuse.
  it("refuses an SVG image that loads a picture from outside", async () => {
    const svg = (inner: string) =>
      `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" xmlns:sodipodi="http://a.test"><sodipodi:namedview/>${inner}<rect width="9" height="9"/></svg>`;
    const file = { kind: "binary", fileName: "d.svg" };
    await expect(
      world().publish(
        VAULT,
        svg('<image href="https://evil.test/c.png"/>'),
        file,
      ),
    ).rejects.toThrow(/it loads https:\/\/evil\.test\/c\.png/);

    const { publish, content } = world();
    const { slug } = await publish(
      VAULT,
      svg('<a href="https://evil.test">x</a>'),
      {
        ...file,
        contentType: "image/svg+xml",
      },
    );
    const raw = await content.request(`/a/${slug}/raw`);
    expect(raw.status).toBe(200);
    expect(raw.headers.get("Content-Disposition")).toMatch(/^attachment/);
  });

  // TEST_SCENARIO: a React component and an interactive page are nothing but code, so there is no static page to fall back to.
  it.each([
    ["a React component", { kind: "jsx" }],
    ["an interactive page", { kind: "html", interactive: true }],
  ])("refuses %s", async (_name, more) => {
    await expect(
      world().publish(VAULT, STATIC, { visibility: "private", ...more }),
    ).rejects.toThrow(/cannot run/);
  });

  // TEST_SCENARIO: a good first version is no way in for a second one that runs code, and the version that was there stays.
  it("refuses a later version with a script and keeps the earlier one", async () => {
    const { publish, library, rows } = world();
    const { id } = await publish(VAULT, STATIC, { kind: "html" });
    await expect(library.update(id, { content: SCRIPTED })).rejects.toThrow(
      /a script/,
    );
    expect(rows.get(id)?.version).toBe(1);
  });

  // TEST_SCENARIO: a page nested thousands of levels deep cannot be read. That is a refusal the agent can act on, not an error of the platform, and its bytes go too.
  it("refuses a page nested too deeply and keeps nothing of it", async () => {
    const { publish, bytes } = world();
    await expect(
      publish(VAULT, "<div>".repeat(20_000), { kind: "html" }),
    ).rejects.toThrow(/nests its elements too deeply/);
    expect(bytes.size).toBe(0);
  });

  // TEST_SCENARIO: an uploaded file stays where its upload link points, and the link works again for a while. The Agent could publish a good page and then upload another one over it, which nobody checked. So the checked bytes are kept apart from the upload, and the upload goes.
  it("keeps what it checked when the upload is written again", async () => {
    const { library, rows, bytes } = world();
    const uploadRef = "library/ada/staging/u1/report.html";
    bytes.set(uploadRef, { content: Buffer.from(STATIC), contentType: "" });
    const { id } = await library.create(
      { title: "Report", uploadRef, fileName: "report.html" },
      { author: "agent", agentId: VAULT },
    );
    const stored = rows.get(id)!.storageRef;
    expect(stored).not.toBe(uploadRef);
    expect(bytes.has(uploadRef)).toBe(false);

    bytes.set(uploadRef, { content: Buffer.from(SCRIPTED), contentType: "" });
    expect(bytes.get(stored)!.content.toString()).toBe(STATIC);
  });

  // TEST_SCENARIO: a new name or type alone makes other bytes of the same file a drawing, with no new bytes to check. The check runs on the bytes that are there, and a refusal leaves the published version as it was.
  it("checks the file again when only its name changes", async () => {
    const { publish, library, rows, bytes } = world();
    const { id } = await publish(
      VAULT,
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.test/a.png"/></svg>',
      { kind: "binary", fileName: "chart.png", contentType: "image/png" },
    );
    await expect(library.update(id, { fileName: "chart.svg" })).rejects.toThrow(
      /loads https:\/\/evil\.test\/a\.png/,
    );
    await expect(
      library.update(id, { contentType: "image/svg+xml" }),
    ).rejects.toThrow(/loads https:\/\/evil\.test\/a\.png/);
    expect(rows.get(id)!.fileName).toBe("chart.png");
    expect(bytes.size).toBe(1);
  });

  // TEST_SCENARIO: bytes that cannot be read back were not checked, so they are not published.
  it("refuses a file it cannot read back", async () => {
    const { library, bytes, rows } = world();
    const uploadRef = "library/ada/staging/u2/report.html";
    bytes.set(uploadRef, { content: Buffer.from(STATIC), contentType: "" });
    const get = bytes.get.bind(bytes);
    bytes.get = (key) => (key === uploadRef ? get(key) : undefined);
    await expect(
      library.create(
        { title: "Report", uploadRef, fileName: "report.html" },
        { author: "agent", agentId: VAULT },
      ),
    ).rejects.toThrow(/could not be read back/);
    expect(rows.size).toBe(0);
  });

  // TEST_SCENARIO: an Agent that is gone has no mark to read. Nothing is published for it, so no artifact is ever marked by a guess; and an ordinary Agent's artifact that outlived it is shared by a key as before.
  it("publishes nothing for an Agent that is gone, and guesses no mark", async () => {
    const { publish, agents, byKey, sharing } = world();
    const { id } = await publish(PLAIN, STATIC, {
      kind: "html",
      visibility: "private",
    });
    agents.delete(PLAIN);
    await expect(
      publish(PLAIN, STATIC, { kind: "html" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await byKey.setSharing(id, { visibility: "public" }).catch(() => {});
    expect(sharing.reached).toBe(true);
  });

  // TEST_SCENARIO: a public link reaches anyone and serves what the Agent writes later, so a Restricted Agent's artifact has none: not when the Agent asks, not when its owner does in the app, at the first publish or afterwards.
  it("makes none of its artifacts public, whoever asks", async () => {
    const { library, byKey, publish, sharing } = world();
    for (const from of [library, byKey])
      await expect(
        from.create(
          { title: "Report", content: STATIC, visibility: "public" },
          { author: "agent", agentId: VAULT },
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const { id } = await publish(VAULT, STATIC, { kind: "html" });
    for (const from of [library, byKey])
      await expect(
        from.setSharing(id, { visibility: "public" }),
      ).rejects.toThrow(/named people/);
    expect(sharing.reached).toBe(false);
  });

  // TEST_SCENARIO: code that mentions a script is text on a page, never markup.
  it("publishes source code as it is", async () => {
    const { publish, content } = world();
    const { slug } = await publish(VAULT, SCRIPTED, {
      kind: "code",
      fileName: "a.html",
    });
    const html = await (await content.request(`/a/${slug}`)).text();
    expect(html).toContain("&#x3C;");
    expect(html).not.toContain("<script");
  });

  // TEST_SCENARIO: the rule belongs to the mark. An ordinary agent of the same owner publishes and shows the same page as before.
  it("leaves an ordinary agent's page alone", async () => {
    const { publish, library } = world();
    const { id } = await publish(PLAIN, SCRIPTED, { kind: "html" });
    const preview = await library.getPreview(id);
    expect(preview?.staticPage).toBe(false);
    expect(preview?.html).toContain("<script>fetch(");
  });
});

describe("showing a Restricted Agent's page", () => {
  // TEST_SCENARIO: the publish check is not what the viewer relies on. Bytes that got past it are still drawn without their script, with a rule of the browser that allows none.
  it("draws no script even when one was stored", async () => {
    const { publish, library, content, rows, bytes } = world();
    const { id, slug } = await publish(VAULT, STATIC, { kind: "html" });
    bytes.set(rows.get(id)!.storageRef, {
      content: Buffer.from(SCRIPTED),
      contentType: "text/html",
    });
    const preview = await library.getPreview(id);
    expect(preview).toMatchObject({ staticPage: true, sealed: false });
    expect(preview?.html).not.toContain("<script");

    const shared = await content.request(`/a/${slug}`);
    expect(await shared.text()).not.toContain("<script");
    const policy = shared.headers.get("Content-Security-Policy");
    expect(policy).toContain("script-src 'none'");
    expect(policy).toMatch(/^sandbox allow-popups/);
    expect(policy).not.toContain("https://cdnjs");
  });

  // TEST_SCENARIO: a browser that gets two media types in one header takes the last. A file stored as "an image, and HTML" would be served as an image and shown as a page, with links that leave unasked. The header names one type, and of a Restricted Agent only a picture of pixels is shown at this address.
  it.each([
    ["chart.png", "image/png, text/html", "image/png", null],
    ["chart.bin", "image/png, text/html", "application/octet-stream", "attach"],
    ["chart.svg", "image/svg+xml", "image/svg+xml", "attach"],
    ["chart.x", "image/x+xml", "image/x+xml", "attach"],
    ["chart.x", "image/png; a=1, text/html", "image/png", null],
  ])(
    "serves %s stored as %s under one type",
    async (fileName, contentType, served, disposition) => {
      const { publish, content } = world();
      const { slug } = await publish(VAULT, "<h1>x</h1>", {
        kind: "binary",
        fileName,
        contentType,
      });
      const raw = await content.request(`/a/${slug}/raw`);
      expect(raw.status).toBe(200);
      expect(raw.headers.get("Content-Type")).toBe(served);
      expect(raw.headers.get("Content-Disposition") !== null).toBe(
        disposition !== null,
      );
    },
  );

  // TEST_SCENARIO: a file that only downloads is offered on a page of the platform inside the static frame. That page alone may start a download; a page the Agent wrote may not.
  it("lets only the platform's download page start a download", async () => {
    const { publish, content } = world();
    const file = await publish(VAULT, "bytes", {
      kind: "binary",
      fileName: "notes.bin",
    });
    const page = await publish(VAULT, STATIC, { kind: "html" });
    const policyOf = async (slug: string) =>
      (await content.request(`/a/${slug}`)).headers.get(
        "Content-Security-Policy",
      );
    expect(await policyOf(file.slug)).toMatch(
      /^sandbox allow-popups allow-popups-to-escape-sandbox allow-downloads;/,
    );
    expect(await policyOf(page.slug)).toMatch(
      /^sandbox allow-popups allow-popups-to-escape-sandbox;/,
    );
  });

  // TEST_SCENARIO: an SVG opened at its own address is a document that loads what it names, so the raw address carries the rule too.
  it("holds the raw file to the same rule", async () => {
    const { publish, content } = world();
    const { slug } = await publish(VAULT, STATIC, { kind: "html" });
    const raw = await content.request(`/a/${slug}/raw`);
    expect(raw.status).toBe(200);
    expect(raw.headers.get("Content-Security-Policy")).toMatch(
      /^sandbox; default-src 'none'/,
    );
  });
});

describe("deleting a Restricted Agent", () => {
  // TEST_SCENARIO: the link ends with the Agent, before any cleanup has run. The cleanup then removes the record and the bytes, and leaves the artifacts of an ordinary Agent.
  it("ends the links at once and removes its artifacts only", async () => {
    const { publish, agents, viewer, cleanup, rows, bytes } = world();
    const gone = await publish(VAULT, STATIC, { kind: "html" });
    const kept = await publish(PLAIN, STATIC, { kind: "html" });
    agents.clear();

    expect((await viewer.resolveArtifact(gone.slug)).state).toBe("not-found");
    expect((await viewer.resolveArtifact(kept.slug)).state).toBe("ok");

    expect(await cleanup.listAgentIds()).toEqual([VAULT]);
    await cleanup.cleanup(VAULT);
    await cleanup.cleanup(PLAIN);
    expect([...rows.keys()]).toEqual([kept.id]);
    expect(bytes.size).toBe(1);
  });
});

describe("the question before a link leaves", () => {
  // TEST_SCENARIO: the person reads the whole address and decides. The page never sends the browser on by itself, and an address that names no web page opens nothing.
  it("shows the whole address and opens nothing by itself", async () => {
    const routes = createLeavingRoutes();
    const asked = await routes.request(
      `/?to=${encodeURIComponent('https://evil.test/?d=<b>"x"')}`,
    );
    const html = await asked.text();
    expect(asked.status).toBe(200);
    expect(html).toContain("<strong>evil.test</strong>");
    expect(html).toContain("https://evil.test/?d=%3Cb%3E%22x%22");
    expect(html).not.toMatch(/<script|http-equiv/i);

    const refused = await routes.request("/?to=javascript:alert(1)");
    expect(refused.status).toBe(400);
    expect(await refused.text()).not.toContain("javascript:");
  });
});
