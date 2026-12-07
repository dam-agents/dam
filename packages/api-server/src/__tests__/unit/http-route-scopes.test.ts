// TEST_OVERVIEW: the artifact-library and telemetry HTTP routes ask the scope their tRPC procedure asks, and refuse before they touch the store: an upload needs `artifacts:manage`, a download `artifacts:read` and an export `telemetry:read`. An Agent key holds nothing on these routes, whatever its lists name.
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import type { Scope, UserIdentity } from "api-server-api";

import type { ApiVariables } from "../../core/http-context.js";
import { createArtifactLibraryRoutes } from "../../modules/artifact-library/library-routes.js";
import type { ArtifactLibraryServiceImpl } from "../../modules/artifact-library/services/artifact-library-service.js";
import type { ArtifactService } from "../../modules/artifacts/services/artifact-service.js";
import { createTelemetryRoutes } from "../../modules/telemetry/routes.js";
import type { UnattachedLog } from "../../modules/telemetry/domain/attach-logs.js";
import type { TelemetryReader } from "../../modules/telemetry/services/telemetry-service.js";

const ownerKey = (...scopes: Scope[]): UserIdentity => ({
  sub: "u1",
  preferredUsername: "u1",
  holder: { kind: "ownerKey", scopes },
  agentIds: "*",
  keyId: "key-owner",
});

/* UNIT_BOUNDARY_DESCRIPTION: the key of Agent a1, holding the given scopes on its own Agent. */
const agentKey = (...itself: Scope[]): UserIdentity => ({
  sub: "u1",
  preferredUsername: "u1",
  holder: { kind: "agentKey", agentId: "a1", itself, subAgents: [] },
  agentIds: ["a1"],
  keyId: "key-a1",
});

function mount(routes: Hono<{ Variables: ApiVariables }>, as: UserIdentity) {
  const app = new Hono<{ Variables: ApiVariables }>();
  app.use("*", (c, next) => {
    c.set("user", as);
    c.set("surface", "ui");
    return next();
  });
  app.route("/", routes);
  return app;
}

function libraryWorld(as: UserIdentity) {
  const artifactLibraryFor = vi.fn(
    () =>
      ({
        resolveContentRef: async () => null,
      }) as unknown as ArtifactLibraryServiceImpl,
  );
  const put = vi.fn(async () => {});
  const app = mount(
    createArtifactLibraryRoutes({
      artifactLibraryFor,
      artifacts: { maxBytes: 1024, put } as unknown as ArtifactService,
    }),
    as,
  );
  return { app, artifactLibraryFor, put };
}

const upload = (app: Hono<{ Variables: ApiVariables }>) =>
  app.request("/upload?filename=a.txt", {
    method: "POST",
    headers: { "content-length": "2", "content-type": "text/plain" },
    body: "hi",
  });

const LOG_ROW = {
  at: "2026-09-16T12:00:01Z",
  spanId: "s1",
  traceId: "t1",
  event: "claude_code.tool_result",
  severity: "INFO",
  service: "claude-code",
  agentId: "a1",
  invocationId: "inv-1",
  attributes: {},
} satisfies UnattachedLog;

function telemetryWorld(as: UserIdentity) {
  const reader = {
    exportLogs: vi.fn(async () => ({
      truncated: false,
      rows: (async function* () {
        yield LOG_ROW;
      })(),
    })),
  } as unknown as TelemetryReader;
  const app = mount(
    createTelemetryRoutes({
      reader,
      listLiveAgentIds: async () => ["a1"],
      listRegisteredAgentIds: async () => ["a1"],
    }),
    as,
  );
  return { app, reader };
}

describe("the artifact library HTTP routes ask the scope of their procedure", () => {
  // TEST_SCENARIO: a key made for a satellite or for reading holds no way to stage a blob in the owner's store, so the upload is refused and nothing is written.
  it("refuses an upload from a key without artifacts:manage", async () => {
    const { app, put } = libraryWorld(ownerKey("satellites:serve"));
    const res = await upload(app);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "forbidden",
      message: "Requires artifacts:manage",
    });
    expect(put).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: staging an upload is on the owner's account, so an Agent key is refused even when its list names the scope.
  it("refuses an upload from an Agent key", async () => {
    const { app, put } = libraryWorld(agentKey("artifacts:manage"));
    const res = await upload(app);
    expect(res.status).toBe(403);
    expect(put).not.toHaveBeenCalled();
  });

  it("stages the upload for the owner", async () => {
    const { app, put } = libraryWorld(ownerKey("artifacts:manage"));
    const res = await upload(app);
    expect(res.status).toBe(200);
    expect(put).toHaveBeenCalledOnce();
  });

  // TEST_SCENARIO: a key without artifacts:read reads nothing, so the download is refused before the library is asked.
  it("refuses a download from a key without artifacts:read", async () => {
    const { app, artifactLibraryFor } = libraryWorld(
      ownerKey("satellites:serve"),
    );
    const res = await app.request("/a1/download");
    expect(res.status).toBe(403);
    expect(artifactLibraryFor).not.toHaveBeenCalled();
  });

  it("answers the download for a key with artifacts:read", async () => {
    const { app, artifactLibraryFor } = libraryWorld(
      ownerKey("artifacts:read"),
    );
    expect((await app.request("/a1/download")).status).toBe(404);
    expect(artifactLibraryFor).toHaveBeenCalledOnce();
  });
});

describe("the telemetry export route asks the scope of its procedure", () => {
  // TEST_SCENARIO: a key without telemetry:read exports no telemetry, so the route is refused before it reads the store.
  it("refuses an export from a key without telemetry:read", async () => {
    const { app, reader } = telemetryWorld(ownerKey("satellites:serve"));
    const res = await app.request("/api/telemetry/export?signal=logs");
    expect(res.status).toBe(403);
    expect(reader.exportLogs).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an Agent key that reads telemetry of its own Agent through the API exports nothing here, of another Agent or of its own: the route refuses it rather than answer an empty file, so a caller cannot read a refusal as "no telemetry".
  it("refuses an export from an Agent key", async () => {
    for (const agentId of ["a2", "a1"]) {
      const { app, reader } = telemetryWorld(agentKey("telemetry:read"));
      const res = await app.request(
        `/api/telemetry/export?signal=logs&agentId=${agentId}`,
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        error: "forbidden",
        message: "Requires telemetry:read",
      });
      expect(reader.exportLogs).not.toHaveBeenCalled();
    }
  });

  it("exports for a key with telemetry:read", async () => {
    const { app, reader } = telemetryWorld(ownerKey("telemetry:read"));
    const res = await app.request("/api/telemetry/export?signal=logs");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(`${JSON.stringify(LOG_ROW)}\n`);
    expect(reader.exportLogs).toHaveBeenCalledOnce();
  });
});
