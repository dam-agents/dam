// TEST_OVERVIEW: the artifact-library and telemetry HTTP routes ask the scope their tRPC procedure asks, and refuse before they touch the store: an upload needs `agents:manage` on a key that is not bound to an agent, and a download or an export needs one of the agent scopes.
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import { ROLES, type Authenticated, type Permission } from "api-server-api";

import type { ApiVariables } from "../../core/http-context.js";
import { roomyBudget } from "../helpers/roomy-budget.js";
import { createArtifactLibraryRoutes } from "../../modules/artifact-library/library-routes.js";
import type { ArtifactLibraryServiceImpl } from "../../modules/artifact-library/services/artifact-library-service.js";
import type { ArtifactService } from "../../modules/artifacts/services/artifact-service.js";
import { createTelemetryRoutes } from "../../modules/telemetry/routes.js";
import type { UnattachedLog } from "../../modules/telemetry/domain/attach-logs.js";
import type { TelemetryReader } from "../../modules/telemetry/services/telemetry-service.js";
import {
  userKeyCaller,
  agentKeyCaller,
  signedInRequest,
} from "../helpers/caller-context.js";

function user(scopes: readonly Permission[]) {
  return userKeyCaller(scopes, "u1");
}

const AGENT_A1 = agentKeyCaller("a1", ROLES.agent, { ownerSub: "u1" });

function mount(routes: Hono<{ Variables: ApiVariables }>, as: Authenticated) {
  const app = new Hono<{ Variables: ApiVariables }>();
  app.use(
    "*",
    signedInRequest(
      as,
      { records: { artifact: async () => ({ owner: "u1", agentId: "a1" }) } },
      "ui",
    ),
  );
  app.route("/", routes);
  return app;
}

function libraryWorld(as: Authenticated) {
  const artifactLibraryFor = vi.fn(
    () =>
      ({
        resolveContentRef: async () => null,
      }) as unknown as ArtifactLibraryServiceImpl,
  );
  const putStream = vi.fn(async () => {});
  const app = mount(
    createArtifactLibraryRoutes({
      artifactLibraryFor,
      artifacts: { maxBytes: 1024, putStream } as unknown as ArtifactService,
      relayDownloads: { linkFor: async () => "/link" },
      budget: roomyBudget(),
    }),
    as,
  );
  return { app, artifactLibraryFor, putStream };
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
  attributes: {},
} satisfies UnattachedLog;

function telemetryWorld(as: Authenticated) {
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
  it("refuses an upload from a key without agents:manage", async () => {
    const { app, putStream } = libraryWorld(user(["satelliteJobs:manage"]));
    const res = await upload(app);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "forbidden",
      message: 'This key does not hold "artifacts:manage".',
    });
    expect(putStream).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: staging an upload is the owner's own operation, as the create procedure says, so a key bound to an agent, which proves that agent, is refused even with the scope.
  it("refuses an upload from a key bound to agents", async () => {
    const { app, putStream } = libraryWorld(AGENT_A1);
    const res = await upload(app);
    expect(res.status).toBe(403);
    expect(putStream).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the owner's key with agents:manage stages the upload.
  it("stages the upload for the owner", async () => {
    const { app, putStream } = libraryWorld(user(["artifacts:manage"]));
    const res = await upload(app);
    expect(res.status).toBe(200);
    expect(putStream).toHaveBeenCalledOnce();
  });

  // TEST_SCENARIO: a key with no agent scope reads nothing, so the download is refused before the library is asked.
  it("refuses a download from a key without an agent scope", async () => {
    const { app, artifactLibraryFor } = libraryWorld(
      user(["satelliteJobs:manage"]),
    );
    const res = await app.request("/a1/download");
    expect(res.status).toBe(403);
    expect(artifactLibraryFor).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a key with an agent scope gets past the decision to the library, which answers not found for an artifact it does not hold.
  it("answers the download for a key with an agent scope", async () => {
    const { app, artifactLibraryFor } = libraryWorld(user(["artifacts:read"]));
    expect((await app.request("/a1/download")).status).toBe(404);
    expect(artifactLibraryFor).toHaveBeenCalledOnce();
  });
});

describe("the telemetry export route asks the scope of its procedure", () => {
  // TEST_SCENARIO: a key with no agent scope exports no telemetry, so the route is refused before it reads the store.
  it("refuses an export from a key without an agent scope", async () => {
    const { app, reader } = telemetryWorld(user(["satelliteJobs:manage"]));
    const res = await app.request("/api/telemetry/export?signal=logs");
    expect(res.status).toBe(403);
    expect(reader.exportLogs).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a key bound to a1 proves a1, which holds no role on a2, so the logs procedure answers not found; the export must refuse it too rather than answer an empty file, so a caller cannot read a refusal as "no telemetry".
  it("refuses an export of an agent the key is not bound to", async () => {
    const { app, reader } = telemetryWorld(AGENT_A1);
    const res = await app.request(
      "/api/telemetry/export?signal=logs&agentId=a2",
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: "not found",
      message: "not found",
    });
    expect(reader.exportLogs).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the owner's key with an agent scope exports the logs as one JSON line per row.
  it("exports for a key with an agent scope", async () => {
    const { app, reader } = telemetryWorld(user(["telemetry:read"]));
    const res = await app.request("/api/telemetry/export?signal=logs");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(`${JSON.stringify(LOG_ROW)}\n`);
    expect(reader.exportLogs).toHaveBeenCalledOnce();
  });
});
