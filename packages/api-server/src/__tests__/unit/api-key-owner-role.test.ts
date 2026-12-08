// TEST_OVERVIEW: An API key outlives the sign-in that made it, so the platform asks Keycloak whether the key's owner may still act, and refuses the key when the answer is no. An install that admits only holders of a required realm role admits a signed-in person by that role; a key must answer to the same role, or a person who lost it keeps a working key, with no expiry, for as long as the key exists.
import { afterEach, describe, expect, it, vi } from "vitest";

const asked: string[] = [];
import {
  authenticatePrincipal,
  createAuth,
} from "../../apps/api-server/admission/auth.js";
import { createKeycloakUserDirectory } from "../../modules/agents/infrastructure/keycloak-user-directory.js";
import { createOwnerActiveProbe } from "../../modules/api-keys/services/owner-active-probe.js";

const REQUIRED_ROLE = "platform-user";
const KEY = "pk_owner_key";
const SITE = { edge: "http", target: "/api/agents" } as const;

function directory(requiredRole?: string) {
  return createKeycloakUserDirectory({
    keycloakUrl: "http://keycloak",
    keycloakRealm: "platform",
    clientId: "platform-api",
    clientSecret: "secret",
    ...(requiredRole === undefined ? {} : { requiredRole }),
  });
}

function stubKeycloak(
  realmRoles: string[],
  roleStatus = 200,
  roleBody: unknown = realmRoles.map((name) => ({ name })),
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      const url = String(input);
      asked.push(url);
      if (url.includes("/protocol/openid-connect/token"))
        return Response.json({ access_token: "token", expires_in: 300 });
      if (url.endsWith("/role-mappings/realm/composite"))
        return Response.json(roleBody, { status: roleStatus });
      if (url.includes("/users/"))
        return Response.json({ id: "owner-1", enabled: true });
      return new Response(null, { status: 404 });
    }),
  );
}

function auth(requiredRole?: string) {
  const userDirectory = directory(requiredRole);
  return createAuth(
    {
      issuers: ["http://keycloak/realms/platform"],
      jwksUrl: "http://keycloak/realms/platform/protocol/openid-connect/certs",
      requiredRole: REQUIRED_ROLE,
    },
    {
      verifyApiKey: async () => ({
        ok: true,
        value: {
          id: "key-1",
          ownerSub: "owner-1",
          scopes: ["agents:operate"],
          agentIds: "*",
        },
      }),
      verifyOwnerActive: createOwnerActiveProbe({ directory: userDirectory }),
    },
  );
}

afterEach(() => {
  asked.length = 0;
  vi.unstubAllGlobals();
});

describe("the role an API key's owner holds", () => {
  // TEST_SCENARIO: the owner is enabled in Keycloak but no longer holds the realm role the install admits, so the key is refused like an unknown key.
  it("refuses a key whose owner lost the required role", async () => {
    stubKeycloak(["another-role"]);
    const refused = await authenticatePrincipal(
      auth(REQUIRED_ROLE).verify,
      KEY,
      SITE,
    );
    expect(refused).toEqual({ ok: false, kind: "unauthorized" });
  });

  // TEST_SCENARIO: the same owner still holds the role, inherited through a group or a composite, so the key works as before. The question is asked of the effective roles, the set a signed-in person's token carries.
  it("admits a key whose owner inherits the required role", async () => {
    stubKeycloak([REQUIRED_ROLE, "another-role"]);
    const admitted = await authenticatePrincipal(
      auth(REQUIRED_ROLE).verify,
      KEY,
      SITE,
    );
    expect(admitted).toMatchObject({
      ok: true,
      principal: { caller: { principal: { kind: "user", id: "owner-1" } } },
    });
    expect(
      asked.some((url) => url.endsWith("/role-mappings/realm/composite")),
    ).toBe(true);
  });

  // TEST_SCENARIO: Keycloak answers the roles with something unusable, so the platform cannot tell whether the owner holds the role. The key is refused as retryable: not admitted, and not thrown away either.
  it("answers retryable when the roles cannot be read", async () => {
    stubKeycloak([], 200, [{}]);
    const answer = await authenticatePrincipal(
      auth(REQUIRED_ROLE).verify,
      KEY,
      SITE,
    );
    expect(answer).toEqual({ ok: false, kind: "auth-unavailable" });
  });

  // TEST_SCENARIO: the role request fails, which is the directory being down, so the answer is retryable like any other directory failure.
  it("answers retryable when the role request fails", async () => {
    stubKeycloak([], 500, { error: "boom" });
    const answer = await authenticatePrincipal(
      auth(REQUIRED_ROLE).verify,
      KEY,
      SITE,
    );
    expect(answer).toEqual({ ok: false, kind: "auth-unavailable" });
  });

  // TEST_SCENARIO: an install whose chart names no required role, or names it as an empty string, admits every enabled owner, so the role read never runs and the key works.
  it("reads no role when the install names none", async () => {
    const used = asked;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        used.push(String(input));
        if (String(input).includes("/protocol/openid-connect/token"))
          return Response.json({ access_token: "token", expires_in: 300 });
        return Response.json({ id: "owner-1", enabled: true });
      }),
    );
    for (const role of [undefined, ""]) {
      used.length = 0;
      const admitted = await authenticatePrincipal(
        auth(role).verify,
        KEY,
        SITE,
      );
      expect(admitted).toMatchObject({ ok: true });
      expect(used.some((url) => url.includes("/role-mappings/"))).toBe(false);
    }
  });
});
