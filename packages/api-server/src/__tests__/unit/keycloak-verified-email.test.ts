// TEST_OVERVIEW: The mailbox the DM Bridge pairs a Slack account with comes from Keycloak's admin API, and it is only good enough when Keycloak itself says the account is enabled and the address is verified. A record that leaves either flag out, types it as something else, carries an empty address, or an API that answers nothing usable is unknown, and unknown pairs nobody.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createKeycloakUserDirectory } from "../../modules/agents/infrastructure/keycloak-user-directory.js";

const directory = createKeycloakUserDirectory({
  keycloakUrl: "http://keycloak",
  keycloakRealm: "platform",
  clientId: "platform-api",
  clientSecret: "secret",
});

type Reply = { status: number; body: unknown };

function stubFetch(record: (url: string) => Reply) {
  const fetchMock = vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes("/protocol/openid-connect/token"))
      return new Response(
        JSON.stringify({ access_token: "token", expires_in: 300 }),
        { status: 200 },
      );
    const reply = record(url);
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the verified mailbox of an owner", () => {
  // TEST_SCENARIO: Keycloak says the account is enabled and the address verified, so the pairing may use it.
  it("answers a verified address on an enabled user", async () => {
    stubFetch(() => ({
      status: 200,
      body: {
        id: "sub-1",
        enabled: true,
        emailVerified: true,
        email: "owner@example.com",
      },
    }));
    expect(await directory.resolveVerifiedEmailBySub("sub-1")).toBe(
      "owner@example.com",
    );
  });

  // TEST_SCENARIO: either flag missing or false leaves the mailbox unusable, and an unknown enabled state is not an enabled one.
  it("refuses an account Keycloak does not call enabled and verified", async () => {
    const bodies = [
      { enabled: false, emailVerified: true, email: "owner@example.com" },
      { enabled: true, emailVerified: false, email: "owner@example.com" },
      { emailVerified: true, email: "owner@example.com" },
      { enabled: true, email: "owner@example.com" },
      { enabled: "true", emailVerified: true, email: "owner@example.com" },
      { enabled: true, emailVerified: "true", email: "owner@example.com" },
      { enabled: true, emailVerified: true, email: "" },
      { enabled: true, emailVerified: true, email: 42 },
      { enabled: true, emailVerified: true },
    ];
    for (const body of bodies) {
      stubFetch(() => ({ status: 200, body }));
      expect(
        await directory.resolveVerifiedEmailBySub("sub-1"),
        JSON.stringify(body),
      ).toBeNull();
      vi.unstubAllGlobals();
    }
  });

  // TEST_SCENARIO: an admin API that refuses, or an unreadable answer, is no mailbox at all.
  it("fails closed when the directory cannot answer", async () => {
    stubFetch(() => ({ status: 404, body: { error: "not found" } }));
    expect(await directory.resolveVerifiedEmailBySub("sub-1")).toBeNull();
    vi.unstubAllGlobals();

    stubFetch(() => ({ status: 200, body: "not a user" }));
    expect(await directory.resolveVerifiedEmailBySub("sub-1")).toBeNull();
    vi.unstubAllGlobals();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("directory down");
      }),
    );
    expect(await directory.resolveVerifiedEmailBySub("sub-1")).toBeNull();
  });

  // TEST_SCENARIO: Keycloak token and admin endpoints may answer with error bodies or malformed JSON; that response text must never enter thrown errors or stderr logs.
  it("keeps provider response text out of errors and logs", async () => {
    const marker = "KC_DIR_SECRET_MARKER_334";
    const stderrChunks: string[] = [];
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        stderrChunks.push(String(chunk));
        return true;
      });
    try {
      const fresh = () =>
        createKeycloakUserDirectory({
          keycloakUrl: "http://keycloak",
          keycloakRealm: "platform",
          clientId: "platform-api",
          clientSecret: "secret",
          requiredRole: "user",
        });

      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(`token err ${marker}`, { status: 401 })),
      );
      const tokenErr = await fresh()
        .resolveByEmail("a@example.com")
        .catch((e: Error) => e);
      expect(tokenErr).toBeInstanceOf(Error);
      expect((tokenErr as Error).message).toContain("401");
      expect((tokenErr as Error).message).not.toContain(marker);

      const stubAdmin = (handler: (url: string) => Response) => {
        vi.stubGlobal(
          "fetch",
          vi.fn(async (input: unknown) => {
            const url = String(input);
            if (url.includes("/protocol/openid-connect/token")) {
              return new Response(
                JSON.stringify({ access_token: "tok", expires_in: 300 }),
                { status: 200 },
              );
            }
            return handler(url);
          }),
        );
      };

      stubAdmin(() => new Response(`email err ${marker}`, { status: 500 }));
      const emailErr = await fresh()
        .resolveByEmail("a@example.com")
        .catch((e: Error) => e);
      expect((emailErr as Error).message).toContain("500");
      expect((emailErr as Error).message).not.toContain(marker);

      stubAdmin(() => new Response(`sub err ${marker}`, { status: 502 }));
      const activeErr = await fresh()
        .isActive("sub-1")
        .catch((e: Error) => e);
      expect((activeErr as Error).message).toContain("502");
      expect((activeErr as Error).message).not.toContain(marker);

      stubAdmin((url) =>
        url.includes("/role-mappings/")
          ? new Response(`role err ${marker}`, { status: 503 })
          : new Response(JSON.stringify({ enabled: true }), { status: 200 }),
      );
      const roleErr = await fresh()
        .isActive("sub-1")
        .catch((e: Error) => e);
      expect((roleErr as Error).message).toContain("503");
      expect((roleErr as Error).message).not.toContain(marker);

      stubAdmin(() => new Response(`search err ${marker}`, { status: 500 }));
      const searchErr = await fresh()
        .searchSubs("alice", 10)
        .catch((e: Error) => e);
      expect((searchErr as Error).message).toContain("500");
      expect((searchErr as Error).message).not.toContain(marker);

      stubAdmin(() => new Response(`bad-json ${marker}`, { status: 200 }));
      expect(await fresh().resolveBySub("sub-1")).toBeNull();
      expect(await fresh().resolveVerifiedEmailBySub("sub-1")).toBeNull();
      expect(stderrChunks.join("")).not.toContain(marker);

      const bearerMarker = "KC_BEARER_SECRET_334";
      vi.unstubAllGlobals();
      const realFetch = globalThis.fetch;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input).includes("/protocol/openid-connect/token")) {
            return new Response(
              JSON.stringify({
                access_token: `tok_${bearerMarker}\r\nbad`,
                expires_in: 300,
              }),
              { status: 200 },
            );
          }
          return realFetch(input, init);
        }),
      );
      const adminFetchErr = await fresh()
        .resolveByEmail("a@example.com")
        .catch((e: Error) => e);
      expect(adminFetchErr).toBeInstanceOf(Error);
      expect((adminFetchErr as Error).message).toBe(
        "Keycloak admin request failed",
      );
      expect((adminFetchErr as Error).message).not.toContain(bearerMarker);
    } finally {
      stderrSpy.mockRestore();
    }
  });
});
