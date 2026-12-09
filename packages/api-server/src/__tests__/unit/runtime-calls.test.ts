// TEST_OVERVIEW: A call into an Agent's own runtime needs the permission its procedure is listed with, over HTTP and over the runtime's socket alike: the session screen and its panels need `sessions:manage`, the live model settings `harnessConfig:read`, a pending restart `lifecycle:manage`, and any procedure not listed `terminal:manage`. Reaching the runtime at all needs `sessions:manage`, and a path no procedure name can have is no call at all.
import { describe, expect, it } from "vitest";
import {
  runtimeCallNeeds,
  runtimePermissionOf,
} from "../../apps/api-server/access/runtime-calls.js";

describe("what a call into an Agent's runtime needs", () => {
  // TEST_SCENARIO: The Agent's page reads live model settings, alone or batched, and applies a pending restart; each needs its own permission besides reaching the runtime.
  it("names the permission of model settings and a pending restart", () => {
    expect(
      runtimeCallNeeds(["harnessConfig.current", "harnessConfig.models"]),
    ).toEqual(new Set(["sessions:manage", "harnessConfig:read"]));
    expect(runtimeCallNeeds(["processes.applyPendingRestart"])).toEqual(
      new Set(["sessions:manage", "lifecycle:manage"]),
    );
  });

  // TEST_SCENARIO: The session screen and its side panels reach the runtime for sessions, files, the browser, changes and a turn's processes, all through `sessions:manage`.
  it("lets the session screen through sessions:manage alone", () => {
    expect(
      runtimeCallNeeds([
        "sessions.list",
        "files.read",
        "changes.diff",
        "processes.output",
        "browser.navigate",
      ]),
    ).toEqual(new Set(["sessions:manage"]));
  });

  // TEST_SCENARIO: skill writes, publishing and the platform's own runtime calls are not listed, so they need `terminal:manage`, and a batch that hides one among allowed calls needs it too.
  it("asks terminal:manage for everything else", () => {
    expect(runtimePermissionOf("skills.writeLocal")).toBe("terminal:manage");
    expect(runtimePermissionOf("runtime.v1.applyState")).toBe(
      "terminal:manage",
    );
    expect(
      runtimeCallNeeds(["harnessConfig.current", "kbPublish.sync"]),
    ).toEqual(
      new Set(["sessions:manage", "harnessConfig:read", "terminal:manage"]),
    );
  });

  // TEST_SCENARIO: tRPC decodes the URL path before it splits a batch on commas, so "files.x%2Cskills.writeLocal" would run skills.writeLocal. A path with a character a procedure name cannot have is no call, even under a namespace the session screen uses.
  it("refuses a procedure hidden by an escaped comma", () => {
    expect(runtimePermissionOf("files.x%2Cskills.writeLocal")).toBeNull();
    expect(runtimeCallNeeds(["sessions.list%2C"])).toBeNull();
    expect(
      runtimeCallNeeds(["sessions.list", "files.x%2Cskills.x"]),
    ).toBeNull();
  });
});
