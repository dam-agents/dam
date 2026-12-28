// TEST_OVERVIEW: a known deleted or expired App address returns 410 at the endpoint and the share host, without signing in, waking a machine, or revealing owner details. Unknown hosts and undeclared endpoints remain 404.
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type {
  DeletedEnvironmentRecord,
  EnvironmentRecord,
} from "../../modules/environments/domain/environment.js";
import { createEnvironmentGate } from "../../modules/environments/gate/environment-gate.js";
import { createEnvironmentFrontDoor } from "../../modules/environments/gate/front-door.js";

const HOST = "preview-abcdef";
const DOMAIN = "env.test";
const DELETED: DeletedEnvironmentRecord = {
  deleted: true,
  host: HOST,
  endpoints: [{ name: "app" }],
};
const EXPIRED: EnvironmentRecord = {
  agentId: "agent-app",
  owningAgentId: "agent-parent",
  owner: "private-owner",
  name: "private-name",
  host: HOST,
  endpoints: [{ name: "app", port: 3000 }],
  createdAt: new Date(0),
  expiresAt: new Date(1),
};

function world(record: EnvironmentRecord | DeletedEnvironmentRecord) {
  const repo = {
    getByHost: async (host: string) => (host === HOST ? record : null),
  };
  const ensureReady = vi.fn();
  const environmentResource = vi.fn(async () => null);
  const visitor = vi.fn(async () => null);
  const gate = createEnvironmentGate({
    domain: DOMAIN,
    scheme: "http",
    repo,
    environmentResource,
    frontDoorUrl: () => "http://share.test/e/app-preview-abcdef",
    panelUrl: (agent: string, address: string, next: string) =>
      `https://app.test/chat/${agent}?open-app=${address}${next}`,
    signOutUrl: () => "http://share.test/out",
    agentOfKey: async () => null,
    recordAgentVisit: async () => {},
    signIn: {
      redeemHandoff: async () => null,
      completeSignIn: async () => null,
      session: async () => null,
      signOut: async () => {},
    },
    platform: { issuers: [], isApiKey: () => false },
    ensureReady,
    stampActivity: async () => {},
    upstream: () => {
      throw new Error("must not relay a gone App");
    },
    brandName: "Test",
  });
  const app = new Hono();
  app.use("*", gate.middleware);
  const share = createEnvironmentFrontDoor({
    domain: DOMAIN,
    panelUrl: (agent: string, address: string, next: string) =>
      `https://app.test/chat/${agent}?open-app=${address}${next}`,
    addressUrl: (address) => `http://${address}.${DOMAIN}`,
    repo,
    environmentResource,
    signIn: {
      handoff: async () => {
        throw new Error("must not sign in to a gone App");
      },
      startChain: async () => null,
      continueChain: async () => null,
    },
    share: {
      visitor,
      alive: async () => false,
      end: async () => {},
      loginPath: () => "/login",
      logoutPath: "/logout",
      logoutUrl: () => "http://share.test/logout",
    },
    brandName: "Test",
  });
  return {
    ensureReady,
    environmentResource,
    visitor,
    request: (address = `app-${HOST}`, accept = "text/html", path = "/") =>
      app.request(`http://${address}.${DOMAIN}${path}`, {
        headers: { host: `${address}.${DOMAIN}`, accept },
      }),
    frontDoor: (address = `app-${HOST}`) =>
      share.request(`http://share.test/${address}`),
  };
}

describe("gone App addresses", () => {
  // TEST_SCENARIO: both entry points recognize a deletion or an expiry before the expiry sweep runs. Neither starts sign-in nor needs a surviving parent or access list.
  it.each([DELETED, EXPIRED])(
    "explains a gone App at both entry points",
    async (record) => {
      const w = world(record);
      for (const response of [await w.request(), await w.frontDoor()]) {
        expect(response.status).toBe(410);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        const body = await response.text();
        expect(body).toContain("This App is gone");
        expect(body).toContain("Ask the person who sent you the link");
        expect(body).not.toMatch(/private-owner|private-name|1970|Try again/);
        expect(body.toLowerCase()).not.toContain("<script");
      }
      const status = await w.request(
        `app-${HOST}`,
        "application/json",
        "/.platform/status",
      );
      expect(status.status).toBe(410);
      expect(status.headers.get("content-type")).toContain("text/plain");
      expect(w.ensureReady).not.toHaveBeenCalled();
      expect(w.environmentResource).not.toHaveBeenCalled();
      expect(w.visitor).not.toHaveBeenCalled();
    },
  );

  // TEST_SCENARIO: a tombstone records declared endpoints only; inventing an endpoint or a host must not look like a known deletion.
  it("keeps unknown hosts and endpoints distinct from deleted Apps", async () => {
    const w = world(DELETED);
    for (const address of [`other-${HOST}`, "app-unknown-abcdef"]) {
      expect((await w.request(address)).status).toBe(404);
      expect((await w.frontDoor(address)).status).toBe(404);
    }
  });
});
