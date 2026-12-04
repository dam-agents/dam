// TEST_OVERVIEW: the artifact routes outside the API's procedures ask what the procedures ask. A download asks artifacts:read and reads the owner's whole library; an upload stages content for an artifact, so it asks artifacts:manage. An Agent key never reaches these routes: the door refuses it.
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import type { Scope } from "api-server-api";
import type { ApiVariables } from "../../core/http-context.js";
import type { ArtifactService } from "../../modules/artifacts/services/artifact-service.js";
import { createArtifactLibraryRoutes } from "../../modules/artifact-library/library-routes.js";
import type { ArtifactLibraryServiceImpl } from "../../modules/artifact-library/services/artifact-library-service.js";

function appFor(scopes: Scope[]) {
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
      holder: { kind: "ownerKey", scopes },
      agentIds: "*",
      keyId: "key-1",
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
  // TEST_SCENARIO: an owner key that reads artifacts asks the whole library.
  it("asks the whole library for a key that reads artifacts", async () => {
    const { app, artifactLibraryFor } = appFor(["artifacts:read"]);
    await app.request("/a1/download");
    expect(artifactLibraryFor.mock.calls[0]![2]).toEqual({});
  });

  // TEST_SCENARIO: a key that does not hold artifacts:read, such as one that only serves a Satellite or reads Connections, is refused before the library is asked.
  it("refuses a key that does not read artifacts", async () => {
    const { app, artifactLibraryFor } = appFor([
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

  // TEST_SCENARIO: a key that only reads artifacts cannot make one, so it cannot stage one either. The refusal comes before the body is read.
  it("refuses a key that only reads artifacts", async () => {
    expect((await upload(appFor(["artifacts:read"]).app)).status).toBe(403);
  });

  // TEST_SCENARIO: a key that manages artifacts passes the check: the next answer is about the upload itself, here its missing length.
  it("lets through a key that manages artifacts", async () => {
    const res = await appFor(["artifacts:manage"]).app.request(
      "/upload?filename=a.txt",
      { method: "POST" },
    );
    expect(res.status).toBe(411);
  });
});
