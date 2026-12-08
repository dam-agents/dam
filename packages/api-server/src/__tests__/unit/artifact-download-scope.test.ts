// TEST_OVERVIEW: the artifact download route reads the library as its caller: a key bound to one Agent proves that Agent and downloads only its artifacts, since the library it asks is scoped to it, and the owner reads the whole library.
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import type { ApiVariables } from "../../core/http-context.js";
import type { ArtifactService } from "../../modules/artifacts/services/artifact-service.js";
import type { Authenticated } from "api-server-api";
import { createArtifactLibraryRoutes } from "../../modules/artifact-library/library-routes.js";
import type { ArtifactLibraryServiceImpl } from "../../modules/artifact-library/services/artifact-library-service.js";
import {
  keyCaller,
  signedIn,
  signedInRequest,
} from "../helpers/caller-context.js";

const ARTIFACTS: Record<string, { owner: string; agentId: string | null }> = {
  a1: { owner: "u1", agentId: "agent-a" },
  b1: { owner: "u1", agentId: "agent-b" },
};

function appFor(caller: Authenticated) {
  const lib = {
    resolveContentRef: () => Promise.resolve(null),
  } as unknown as ArtifactLibraryServiceImpl;
  const artifactLibraryFor = vi.fn(
    (_owner: string, _surface: string, _opts?: object) => lib,
  );
  const app = new Hono<{ Variables: ApiVariables }>();
  app.use(
    "*",
    signedInRequest(
      caller,
      { records: { artifact: async (id) => ARTIFACTS[id] ?? null } },
      "ui",
    ),
  );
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
  // TEST_SCENARIO: a key bound to one agent proves that agent: its own artifact is read through a library scoped to it, and another agent's artifact is not found before any library is asked.
  it("asks a library scoped to the agent a key is bound to", async () => {
    const { app, artifactLibraryFor } = appFor(
      keyCaller(["agents:read"], ["agent-a"], "u1"),
    );
    expect((await app.request("/a1/download")).status).toBe(404);
    expect(artifactLibraryFor.mock.calls[0]![2]).toEqual({
      scope: { kind: "agent", agentId: "agent-a" },
    });

    expect((await app.request("/b1/download")).status).toBe(404);
    expect(artifactLibraryFor).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: the owner, signed in or through a key bound to every agent, asks the whole library.
  it("asks the whole library for the owner", async () => {
    for (const caller of [
      signedIn("u1"),
      keyCaller(["agents:read"], "*", "u1"),
    ]) {
      const { app, artifactLibraryFor } = appFor(caller);
      await app.request("/a1/download");
      expect(artifactLibraryFor.mock.calls[0]![2]).toEqual({});
    }
  });
});
