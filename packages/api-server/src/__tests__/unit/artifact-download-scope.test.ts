// TEST_OVERVIEW: the artifact download route reads the library as its caller: a key bound to some Agents downloads only their artifacts, since the library it asks is scoped to them, and the owner reads the whole library. A key with no scope on Agents downloads nothing, and an upload asks what creating an artifact asks: managing Agents, of every Agent.
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import type { Scope } from "api-server-api";
import type { ApiVariables } from "../../core/http-context.js";
import type { ArtifactService } from "../../modules/artifacts/services/artifact-service.js";
import { createArtifactLibraryRoutes } from "../../modules/artifact-library/library-routes.js";
import type { ArtifactLibraryServiceImpl } from "../../modules/artifact-library/services/artifact-library-service.js";

function appFor(
  agentIds: readonly string[] | "*",
  scopes: Scope[] = ["agents:read"],
) {
  const lib = {
    resolveContentRef: () => Promise.resolve(null),
  } as unknown as ArtifactLibraryServiceImpl;
  const artifactLibraryFor = vi.fn(
    (_owner: string, _surface: string, _opts?: object) => lib,
  );
  const app = new Hono<{ Variables: ApiVariables }>();
  app.use("*", (c, next) => {
    c.set("user", {
      sub: "u1",
      preferredUsername: "u1",
      scopes,
      agentIds: agentIds as string[] | "*",
    });
    c.set("surface", "ui");
    return next();
  });
  app.route(
    "/",
    createArtifactLibraryRoutes({
      artifactLibraryFor,
      artifacts: {} as unknown as ArtifactService,
    }),
  );
  return { app, artifactLibraryFor };
}

describe("the artifact download route", () => {
  // TEST_SCENARIO: a key bound to one agent asks a library scoped to that agent, and one bound to two asks a library scoped to both, so an artifact of any other agent is not found.
  it("asks a library scoped to the agents a key is bound to", async () => {
    const one = appFor(["agent-a"]);
    expect((await one.app.request("/a1/download")).status).toBe(404);
    expect(one.artifactLibraryFor.mock.calls[0]![2]).toEqual({
      scope: { kind: "agent", agentId: "agent-a" },
    });

    const two = appFor(["agent-a", "agent-b"]);
    await two.app.request("/a1/download");
    expect(two.artifactLibraryFor.mock.calls[0]![2]).toEqual({
      scope: { kind: "agents", agentIds: ["agent-a", "agent-b"] },
    });
  });

  // TEST_SCENARIO: the owner, and a key bound to every agent, ask the whole library.
  it("asks the whole library for the owner", async () => {
    const { app, artifactLibraryFor } = appFor("*");
    await app.request("/a1/download");
    expect(artifactLibraryFor.mock.calls[0]![2]).toEqual({});
  });

  // TEST_SCENARIO: a key that holds no scope on Agents, such as one that only serves a Satellite or reads credentials, is refused before the library is asked.
  it("refuses a key with no scope on agents", async () => {
    const { app, artifactLibraryFor } = appFor("*", [
      "satellites:serve",
      "credentials:read",
    ]);
    const res = await app.request("/a1/download");
    expect(res.status).toBe(403);
    expect(artifactLibraryFor).not.toHaveBeenCalled();
  });
});

describe("the artifact upload route", () => {
  const upload = (app: Hono<{ Variables: ApiVariables }>) =>
    app.request("/upload?filename=a.txt", { method: "POST", body: "x" });

  // TEST_SCENARIO: an upload stages content for an artifact. A key that only reads or operates Agents, or that manages only some of them, cannot create an artifact, so it cannot stage one either. The refusal comes before the body is read.
  it.each<[string, Scope[], readonly string[] | "*"]>([
    ["reads agents", ["agents:read"], "*"],
    ["operates agents", ["agents:read", "agents:operate"], "*"],
    ["manages only some agents", ["agents:manage"], ["agent-a"]],
  ])("refuses a key that %s", async (_, scopes, agentIds) => {
    expect((await upload(appFor(agentIds, scopes).app)).status).toBe(403);
  });

  // TEST_SCENARIO: a caller who manages every Agent passes the check: the next answer is about the upload itself, here its missing length.
  it("lets through a caller who manages every agent", async () => {
    const res = await appFor("*", ["agents:manage"]).app.request(
      "/upload?filename=a.txt",
      { method: "POST" },
    );
    expect(res.status).toBe(411);
  });
});
