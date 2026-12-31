import crypto from "node:crypto";
import { describe, it, expect } from "vitest";
import {
  createGitHubAppEngine,
  describeAppRejection,
} from "../../modules/connections/infrastructure/github-app-engine.js";
import { RefusedTarget } from "../../modules/connections/infrastructure/refused-target.js";

const NOW_MS = 1_800_000_000_000;
const GHE_UNREACHABLE =
  "Couldn't connect to the GitHub server at ghe.example.com. The problem is the connection to that server, not your setup. To fix it, try again later, and check the server's status page.";
const NOW_SEC = Math.floor(NOW_MS / 1000);

const { privateKey: PRIVATE_KEY_PEM, publicKey: PUBLIC_KEY_PEM } =
  crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
  });

interface RecordedCall {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: string | undefined;
}

function makeEngine(respond: (call: RecordedCall) => Response) {
  const calls: RecordedCall[] = [];
  const engine = createGitHubAppEngine({
    now: () => NOW_MS,
    fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
      const call: RecordedCall = {
        url: String(url),
        method: init?.method,
        headers: (init?.headers as Record<string, string>) ?? {},
        body: typeof init?.body === "string" ? init.body : undefined,
      };
      calls.push(call);
      return respond(call);
    }) as typeof fetch,
  });
  return { engine, calls };
}

function jsonResponse(data: unknown, status = 201): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mint(engine: ReturnType<typeof makeEngine>["engine"]) {
  return engine.mintInstallationToken({
    id: "connection:conn-1:github-app",
    appId: "123456",
    installationId: "987654",
    privateKeyPem: PRIVATE_KEY_PEM,
    apiBaseUrl: "https://api.github.com",
  });
}

function decodeJwt(jwt: string) {
  const [h, p, s] = jwt.split(".");
  return {
    segments: jwt.split(".").length,
    header: JSON.parse(Buffer.from(h, "base64url").toString("utf8")),
    payload: JSON.parse(Buffer.from(p, "base64url").toString("utf8")),
    signingInput: `${h}.${p}`,
    signature: Buffer.from(s, "base64url"),
  };
}

describe("github app engine mintInstallationToken", () => {
  it("POSTs to the installation-token endpoint with a signed app JWT", async () => {
    const { engine, calls } = makeEngine(() =>
      jsonResponse({ token: "ghs_abc", expires_at: "2027-01-15T13:00:00Z" }),
    );
    await mint(engine);

    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(
      "https://api.github.com/app/installations/987654/access_tokens",
    );
    expect(calls[0].headers["Accept"]).toBe("application/vnd.github+json");
    expect(calls[0].headers["X-GitHub-Api-Version"]).toBe("2022-11-28");
    expect(calls[0].headers["User-Agent"]).toBeTruthy();

    const auth = calls[0].headers["Authorization"];
    expect(auth?.startsWith("Bearer ")).toBe(true);
    const jwt = decodeJwt(auth.slice("Bearer ".length));
    expect(jwt.segments).toBe(3);
    expect(jwt.header).toEqual({ alg: "RS256", typ: "JWT" });
    expect(jwt.payload.iss).toBe("123456");
    expect(jwt.payload.iat).toBe(NOW_SEC - 60);
    expect(jwt.payload.exp).toBe(NOW_SEC + 600);
    expect(
      crypto.verify(
        "RSA-SHA256",
        Buffer.from(jwt.signingInput),
        PUBLIC_KEY_PEM,
        jwt.signature,
      ),
    ).toBe(true);
  });

  it("returns the token and expiry parsed from expires_at", async () => {
    const { engine } = makeEngine(() =>
      jsonResponse({ token: "ghs_abc", expires_at: "2027-01-15T13:00:00Z" }),
    );
    const tokens = await mint(engine);
    expect(tokens.accessToken).toBe("ghs_abc");
    expect(tokens.expiresAt).toBe(
      Math.floor(Date.parse("2027-01-15T13:00:00Z") / 1000),
    );
  });

  it("falls back to a one-hour horizon when expires_at is absent", async () => {
    const { engine } = makeEngine(() => jsonResponse({ token: "ghs_abc" }));
    const tokens = await mint(engine);
    expect(tokens.expiresAt).toBe(NOW_SEC + 3600);
  });

  it("falls back to a one-hour horizon when expires_at is unparseable", async () => {
    const { engine } = makeEngine(() =>
      jsonResponse({ token: "ghs_abc", expires_at: "not-a-date" }),
    );
    const tokens = await mint(engine);
    expect(tokens.expiresAt).toBe(NOW_SEC + 3600);
  });

  it("strips a trailing slash from the API base URL", async () => {
    const { engine, calls } = makeEngine(() =>
      jsonResponse({ token: "ghs_abc" }),
    );
    await engine.mintInstallationToken({
      id: "connection:conn-1:github-app",
      appId: "123456",
      installationId: "987654",
      privateKeyPem: PRIVATE_KEY_PEM,
      apiBaseUrl: "https://ghe.example.com/api/v3/",
    });
    expect(calls[0].url).toBe(
      "https://ghe.example.com/api/v3/app/installations/987654/access_tokens",
    );
  });

  it("throws on a non-2xx response, surfacing the status", async () => {
    const { engine } = makeEngine(
      () => new Response("Bad credentials", { status: 401 }),
    );
    await expect(mint(engine)).rejects.toThrow(/401/);
  });

  it("throws when the response carries no token", async () => {
    const { engine } = makeEngine(() => jsonResponse({ expires_at: "x" }));
    await expect(mint(engine)).rejects.toThrow(/no token/);
  });

  it("throws a clear error when the private key can't sign", async () => {
    const { engine, calls } = makeEngine(() => jsonResponse({ token: "x" }));
    await expect(
      engine.mintInstallationToken({
        id: "connection:conn-1:github-app",
        appId: "123456",
        installationId: "987654",
        privateKeyPem: "not-a-key",
        apiBaseUrl: "https://api.github.com",
      }),
    ).rejects.toThrow(/could not sign/);
    expect(calls).toHaveLength(0);
  });
});

describe("github app engine token scoping", () => {
  const scopedMint = (
    engine: ReturnType<typeof makeEngine>["engine"],
    scope: {
      repositories?: string[];
      repositoryIds?: number[];
      permissions?: Record<string, string>;
    },
  ) =>
    engine.mintInstallationToken({
      id: "connection:conn-1:github-app",
      appId: "123456",
      installationId: "987654",
      privateKeyPem: PRIVATE_KEY_PEM,
      apiBaseUrl: "https://api.github.com",
      ...scope,
    });

  it("sends no body and no content-type when nothing is scoped", async () => {
    const { engine, calls } = makeEngine(() =>
      jsonResponse({ token: "ghs_abc" }),
    );
    await mint(engine);
    expect(calls[0].body).toBeUndefined();
    expect(calls[0].headers["Content-Type"]).toBeUndefined();
  });

  it("sends no body when the scope is present but empty", async () => {
    const { engine, calls } = makeEngine(() =>
      jsonResponse({ token: "ghs_abc" }),
    );
    await scopedMint(engine, { repositories: [], permissions: {} });
    expect(calls[0].body).toBeUndefined();
    expect(calls[0].headers["Content-Type"]).toBeUndefined();
  });

  it("sends repositories in the request body", async () => {
    const { engine, calls } = makeEngine(() =>
      jsonResponse({ token: "ghs_abc" }),
    );
    await scopedMint(engine, { repositories: ["docs"] });
    expect(calls[0].headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(calls[0].body!)).toEqual({ repositories: ["docs"] });
  });

  it("sends permissions in the request body", async () => {
    const { engine, calls } = makeEngine(() =>
      jsonResponse({ token: "ghs_abc" }),
    );
    await scopedMint(engine, { permissions: { contents: "read" } });
    expect(JSON.parse(calls[0].body!)).toEqual({
      permissions: { contents: "read" },
    });
  });

  it("sends both halves together when both are scoped", async () => {
    const { engine, calls } = makeEngine(() =>
      jsonResponse({ token: "ghs_abc" }),
    );
    await scopedMint(engine, {
      repositories: ["docs", "handbook"],
      permissions: { contents: "read", metadata: "read" },
    });
    expect(JSON.parse(calls[0].body!)).toEqual({
      repositories: ["docs", "handbook"],
      permissions: { contents: "read", metadata: "read" },
    });
  });

  it("marks a 422 on a scoped request as permanently rejected", async () => {
    const { engine } = makeEngine(
      () => new Response("no access to repository", { status: 422 }),
    );
    await expect(
      scopedMint(engine, { repositories: ["gone"] }),
    ).rejects.toMatchObject({ status: 422, oauthError: "invalid_grant" });
  });

  it("leaves a 422 on an unscoped request retryable", async () => {
    const { engine } = makeEngine(() => new Response("nope", { status: 422 }));
    await expect(mint(engine)).rejects.toMatchObject({
      status: 422,
      oauthError: undefined,
    });
  });

  it("still reports a rejected key as invalid_client when scoped", async () => {
    const { engine } = makeEngine(
      () => new Response("Bad credentials", { status: 401 }),
    );
    await expect(
      scopedMint(engine, { repositories: ["docs"] }),
    ).rejects.toMatchObject({ status: 401, oauthError: "invalid_client" });
  });

  it("sends repository ids under GitHub's own key name", async () => {
    const { engine, calls } = makeEngine(() =>
      jsonResponse({ token: "ghs_abc" }),
    );
    await scopedMint(engine, { repositoryIds: [12, 34] });
    expect(JSON.parse(calls[0].body!)).toEqual({ repository_ids: [12, 34] });
  });

  it("sends ids alone when both ids and names are given", async () => {
    const { engine, calls } = makeEngine(() =>
      jsonResponse({ token: "ghs_abc" }),
    );
    await scopedMint(engine, {
      repositories: ["docs"],
      repositoryIds: [12],
    });
    const body = JSON.parse(calls[0].body!);
    expect(body).toEqual({ repository_ids: [12] });
    expect(body).not.toHaveProperty("repositories");
  });

  it("falls back to names when the id list is empty", async () => {
    const { engine, calls } = makeEngine(() =>
      jsonResponse({ token: "ghs_abc" }),
    );
    await scopedMint(engine, { repositories: ["docs"], repositoryIds: [] });
    expect(JSON.parse(calls[0].body!)).toEqual({ repositories: ["docs"] });
  });
});

describe("github app engine readInstallation", () => {
  const read = (engine: ReturnType<typeof makeEngine>["engine"]) =>
    engine.readInstallation({
      id: "template:github-app",
      appId: "123456",
      installationId: "987654",
      privateKeyPem: PRIVATE_KEY_PEM,
      apiBaseUrl: "https://api.github.com",
    });

  function installationResponse(
    selection: "all" | "selected",
    permissions: Record<string, string> = { contents: "write", issues: "read" },
  ) {
    return jsonResponse(
      {
        permissions,
        repository_selection: selection,
        account: { login: "dam-agents" },
      },
      200,
    );
  }

  function respondFor(selection: "all" | "selected") {
    return (call: RecordedCall) => {
      if (call.url.endsWith("/app/installations/987654")) {
        return installationResponse(selection);
      }
      if (call.url.includes("/access_tokens")) {
        return jsonResponse({ token: "ghs_probe" });
      }
      return jsonResponse({ repositories: [{ id: 12, name: "docs" }] });
    };
  }

  it("returns the installation's granted permissions", async () => {
    const { engine, calls } = makeEngine(respondFor("all"));
    const info = await read(engine);
    expect(calls[0].url).toBe(
      "https://api.github.com/app/installations/987654",
    );
    expect(info.permissions).toEqual({ contents: "write", issues: "read" });
    expect(info.accountLogin).toBe("dam-agents");
  });

  it("lists repositories for an all-repositories installation too", async () => {
    const { engine } = makeEngine(respondFor("all"));
    const info = await read(engine);
    expect(info.repositorySelection).toBe("all");
    expect(info.repositories).toEqual([{ id: 12, name: "docs" }]);
  });

  it("mints a token and lists repositories for a selected installation", async () => {
    const { engine, calls } = makeEngine((call) => {
      if (call.url.endsWith("/app/installations/987654")) {
        return installationResponse("selected");
      }
      if (call.url.includes("/access_tokens")) {
        return jsonResponse({ token: "ghs_probe" });
      }
      return jsonResponse({
        repositories: [
          { id: 12, name: "docs" },
          { id: 34, name: "handbook" },
        ],
      });
    });

    const info = await read(engine);
    expect(info.repositories).toEqual([
      { id: 12, name: "docs" },
      { id: 34, name: "handbook" },
    ]);
    const listing = calls.find((c) => c.url.includes("/installation/repos"));
    expect(listing?.headers["Authorization"]).toBe("Bearer ghs_probe");
    const mintCall = calls.find((c) => c.url.includes("/access_tokens"));
    expect(mintCall?.body).toBeUndefined();
  });

  it("follows pages until a short one, then stops", async () => {
    const pages: Record<string, { id: number; name: string }[]> = {
      "page=1": Array.from({ length: 100 }, (_, i) => ({
        id: i + 1,
        name: `r${i + 1}`,
      })),
      "page=2": [{ id: 101, name: "last" }],
    };
    const { engine, calls } = makeEngine((call) => {
      if (call.url.endsWith("/app/installations/987654")) {
        return installationResponse("selected");
      }
      if (call.url.includes("/access_tokens")) {
        return jsonResponse({ token: "ghs_probe" });
      }
      const page = call.url.includes("page=2") ? "page=2" : "page=1";
      return jsonResponse({ repositories: pages[page] });
    });

    const info = await read(engine);
    expect(info.repositories).toHaveLength(101);
    expect(
      calls.filter((c) => c.url.includes("/installation/repos")),
    ).toHaveLength(2);
  });

  // TEST_SCENARIO: a custom host can answer the installation with a hostile account login and repository names, and the connection page and the CLI print both, so they arrive stripped of control bytes and capped.
  it("cleans the account and repository labels a hostile host returns", async () => {
    const hostile = `\u001b[31m${"r".repeat(5000)}`;
    const { engine } = makeEngine((call) =>
      call.url.endsWith("/app/installations/987654")
        ? jsonResponse({
            permissions: {},
            repository_selection: "selected",
            account: { login: hostile },
          })
        : call.url.includes("/access_tokens")
          ? jsonResponse({ token: "ghs_probe" })
          : jsonResponse({ repositories: [{ id: 12, name: hostile }] }),
    );
    const info = await read(engine);

    expect(info.accountLogin).toBe(`[31m${"r".repeat(196)}`);
    expect(info.repositories).toEqual([
      { id: 12, name: `[31m${"r".repeat(196)}` },
    ]);
  });

  it("works when the method is called detached from the engine", async () => {
    const { engine } = makeEngine((call) =>
      call.url.endsWith("/app/installations/987654")
        ? installationResponse("selected")
        : call.url.includes("/access_tokens")
          ? jsonResponse({ token: "ghs_probe" })
          : jsonResponse({ repositories: [{ id: 12, name: "docs" }] }),
    );
    const { readInstallation } = engine;
    const info = await readInstallation({
      id: "template:github-app",
      appId: "123456",
      installationId: "987654",
      privateKeyPem: PRIVATE_KEY_PEM,
      apiBaseUrl: "https://api.github.com",
    });
    expect(info.repositories).toEqual([{ id: 12, name: "docs" }]);
  });

  it("keeps the permissions when the repository listing fails", async () => {
    const { engine } = makeEngine((call) => {
      if (call.url.endsWith("/app/installations/987654")) {
        return installationResponse("selected");
      }
      if (call.url.includes("/access_tokens")) {
        return jsonResponse({ token: "ghs_probe" });
      }
      return new Response("Resource not accessible by integration", {
        status: 403,
      });
    });

    const info = await read(engine);
    expect(info.permissions).toEqual({ contents: "write", issues: "read" });
    expect(info.repositories).toEqual([]);
    expect(info.repositoriesUnavailable).toMatch(/403/);
  });

  it("keeps the permissions when the token for listing cannot be minted", async () => {
    const { engine } = makeEngine((call) =>
      call.url.endsWith("/app/installations/987654")
        ? installationResponse("selected")
        : new Response("nope", { status: 422 }),
    );
    const info = await read(engine);
    expect(info.permissions).toEqual({ contents: "write", issues: "read" });
    expect(info.repositoriesUnavailable).toBeTruthy();
  });

  // TEST_SCENARIO: when the installation read succeeds but the repository listing is refused by the outbound target guard, readInstallation preserves the RefusedTarget reason in repositoriesUnavailable instead of replacing it with the generic fallback.
  it("preserves a RefusedTarget reason when the repository listing is refused", async () => {
    const { engine } = makeEngine((call) => {
      if (call.url.endsWith("/app/installations/987654")) {
        return installationResponse("selected");
      }
      if (call.url.includes("/access_tokens")) {
        return jsonResponse({ token: "ghs_probe" });
      }
      throw new RefusedTarget(
        "https://api.github.com answered with a redirect",
      );
    });

    const info = await read(engine);
    expect(info.permissions).toEqual({ contents: "write", issues: "read" });
    expect(info.repositories).toEqual([]);
    expect(info.repositoriesUnavailable).toBe(
      "https://api.github.com answered with a redirect",
    );
  });

  it("revokes the token it minted for the listing", async () => {
    const { engine, calls } = makeEngine(respondFor("selected"));
    await read(engine);
    const revoke = calls.find((c) => c.url.endsWith("/installation/token"));
    expect(revoke?.method).toBe("DELETE");
    expect(revoke?.headers["Authorization"]).toBe("Bearer ghs_probe");
  });

  it("still returns the listing when revoking the probe token fails", async () => {
    const { engine } = makeEngine((call) => {
      if (call.url.endsWith("/installation/token")) {
        return new Response("boom", { status: 500 });
      }
      return respondFor("selected")(call);
    });
    const info = await read(engine);
    expect(info.repositories).toEqual([{ id: 12, name: "docs" }]);
    expect(info.repositoriesUnavailable).toBeUndefined();
  });

  it("flags the list as truncated when the page cap is hit", async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      name: `r${i + 1}`,
    }));
    const { engine } = makeEngine((call) => {
      if (call.url.endsWith("/app/installations/987654")) {
        return installationResponse("all");
      }
      if (call.url.includes("/access_tokens")) {
        return jsonResponse({ token: "ghs_probe" });
      }
      return jsonResponse({ repositories: full });
    });

    const info = await read(engine);
    expect(info.repositoriesTruncated).toBe(true);
    expect(info.repositories).toHaveLength(500);
  });

  it("does not flag a list that ended before the cap", async () => {
    const { engine } = makeEngine(respondFor("selected"));
    const info = await read(engine);
    expect(info.repositoriesTruncated).toBeUndefined();
  });

  it("surfaces the status when the installation cannot be read", async () => {
    const { engine } = makeEngine(
      () => new Response("Not Found", { status: 404 }),
    );
    await expect(read(engine)).rejects.toThrow(
      /could not read the installation/,
    );
  });
});

describe("github app engine names the wrong input", () => {
  const githubError = (message: string, status: number) => () =>
    jsonResponse({ message, status: String(status) }, status);

  it("blames the App ID when GitHub has no such app", async () => {
    const { engine } = makeEngine(githubError("Integration not found", 404));
    await expect(mint(engine)).rejects.toMatchObject({
      status: 404,
      oauthError: "invalid_client",
      userMessage: expect.stringMatching(
        /^The App ID is wrong: GitHub has no app with App ID 123456\./,
      ),
    });
  });

  it("blames the App ID when it is not a number", () => {
    expect(
      describeAppRejection(
        401,
        JSON.stringify({
          message: "'Issuer' claim ('iss') must be an Integer",
        }),
        { appId: "my-app", installationId: "987654", scoped: false },
      ),
    ).toMatch(/^The App ID is wrong: "my-app" is not an App ID\./);
  });

  it("blames the private key when it belongs to another app", async () => {
    const { engine } = makeEngine(
      githubError("A JSON web token could not be decoded", 401),
    );
    await expect(mint(engine)).rejects.toMatchObject({
      userMessage: expect.stringMatching(
        /^The private key does not belong to the app with App ID 123456\./,
      ),
    });
  });

  it("blames the Installation ID when the app has no such installation", async () => {
    const { engine } = makeEngine(githubError("Not Found", 404));
    await expect(mint(engine)).rejects.toMatchObject({
      userMessage: expect.stringMatching(
        /^The Installation ID is wrong: the app with App ID 123456 has no installation 987654\. Install the app/,
      ),
    });
  });

  it("names the installation when GitHub refuses it", async () => {
    const { engine } = makeEngine(
      githubError("This installation has been suspended", 403),
    );
    await expect(mint(engine)).rejects.toMatchObject({
      userMessage: expect.stringContaining(
        "installation 987654. Check that the installation is not suspended and that the app is still installed.",
      ),
    });
  });

  it("names the scope when GitHub refuses a narrowed token", () => {
    expect(
      describeAppRejection(
        422,
        JSON.stringify({
          message: "There is at least one repository that does not exist",
        }),
        { appId: "123456", installationId: "987654", scoped: true },
      ),
    ).toMatch(/^GitHub refused the repositories or permissions/);
  });

  it("leaves a server error without advice", async () => {
    const { engine } = makeEngine(() => new Response("boom", { status: 502 }));
    const err = await mint(engine).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 502 });
    expect((err as { userMessage?: string }).userMessage).toBeUndefined();
  });

  it("names the host when GitHub cannot be reached", async () => {
    const { engine } = makeEngine(() => {
      throw new TypeError("fetch failed");
    });
    await expect(mint(engine)).rejects.toThrow(
      "Couldn't connect to the GitHub server at api.github.com. The problem is the connection to that server, not your setup. To fix it, try again later, and check https://www.githubstatus.com.",
    );
  });

  // TEST_SCENARIO: a GitHub Enterprise server that is down makes the installation read fail with a connect timeout. The person reads which server could not be reached, that their setup is not the cause, and what to do next, never the transport's "fetch failed".
  it("says which GitHub Enterprise server is down when reading the installation", async () => {
    const { engine } = makeEngine(() => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("Connect Timeout Error"), {
          code: "UND_ERR_CONNECT_TIMEOUT",
        }),
      });
    });
    const err = await engine
      .readInstallation({
        id: "connection:conn-1:github-enterprise-app",
        appId: "123456",
        installationId: "987654",
        privateKeyPem: PRIVATE_KEY_PEM,
        apiBaseUrl: "https://github.ibm.com/api/v3",
      })
      .catch((e: Error) => e);
    expect((err as Error).message).toBe(
      "Couldn't connect to the GitHub server at github.ibm.com. The problem is the connection to that server, not your setup. To fix it, try again later, and check the server's status page.",
    );
  });

  // TEST_SCENARIO: a host name that does not resolve may be a typo in a host the person typed, or a server whose name is gone, so the message asks to check the name first and then gives the outage advice.
  it("asks to check the host name when it does not resolve", async () => {
    const { engine } = makeEngine(() => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(
          new Error("getaddrinfo ENOTFOUND ghe.exmaple.com"),
          { code: "ENOTFOUND" },
        ),
      });
    });
    const err = await engine
      .listUserInstallationAccounts({
        id: "conn-1",
        apiBaseUrl: "https://ghe.exmaple.com/api/v3",
        accessToken: "ghu_tok",
      })
      .catch((e: Error) => e);
    expect((err as Error).message).toBe(
      "Couldn't find the GitHub server at ghe.exmaple.com: the host name doesn't resolve. Check the host name. If it is right, the server may be down: try again later, and check the server's status page.",
    );
  });

  it("names the wrong input when reading the installation too", async () => {
    const { engine } = makeEngine(githubError("Integration not found", 404));
    await expect(
      engine.readInstallation({
        id: "template:github-app",
        appId: "123456",
        installationId: "987654",
        privateKeyPem: PRIVATE_KEY_PEM,
        apiBaseUrl: "https://api.github.com",
      }),
    ).rejects.toMatchObject({
      userMessage: expect.stringMatching(/^The App ID is wrong/),
    });
  });

  // TEST_SCENARIO: provider response text and malformed JSON from any GitHub App endpoint never leak into thrown errors, userMessage, or returned probe results.
  it("keeps provider response text out of errors and probe results", async () => {
    const marker = "GH_PROVIDER_SECRET_MARKER_991";

    for (const status of [401, 403, 422, 500]) {
      const { engine } = makeEngine(() =>
        jsonResponse({ message: `oops ${marker}` }, status),
      );
      const err = await engine
        .mintInstallationToken({
          id: "connection:conn-1:github-app",
          appId: "123456",
          installationId: "987654",
          privateKeyPem: PRIVATE_KEY_PEM,
          apiBaseUrl: "https://api.github.com",
          repositories: ["docs"],
        })
        .catch((e: Error & { userMessage?: string }) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain(String(status));
      expect((err as Error).message).not.toContain(marker);
      expect((err as { userMessage?: string }).userMessage ?? "").not.toContain(
        marker,
      );
    }

    const shortMarker = "S3CR3T99";
    const { engine: badMintJson } = makeEngine(
      () =>
        new Response(`${shortMarker} not-json`, {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
    );
    const badMintErr = await mint(badMintJson).catch((e: Error) => e);
    expect(badMintErr).toBeInstanceOf(Error);
    expect((badMintErr as Error).name).not.toBe("SyntaxError");
    expect((badMintErr as Error).message).toBe(
      "GitHub App connection:conn-1:github-app: installation-token response contained no token",
    );
    expect((badMintErr as Error).message).not.toContain(shortMarker);

    const { engine: scopeFail } = makeEngine(
      () => new Response(`scoped error ${marker}`, { status: 422 }),
    );
    const scopeErr = await scopeFail
      .scopeUserToken({
        id: "conn-1",
        apiBaseUrl: "https://api.github.com",
        clientId: "cid",
        clientSecret: "csec",
        accessToken: "ghu_tok",
        targetId: 42,
      })
      .catch((e: Error) => e);
    expect(scopeErr).toBeInstanceOf(Error);
    expect((scopeErr as Error).message).toContain("422");
    expect((scopeErr as Error).message).not.toContain(marker);

    const { engine: scopeBadJson } = makeEngine(
      () =>
        new Response(`${shortMarker} bad-json`, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const scopeBadErr = await scopeBadJson
      .scopeUserToken({
        id: "conn-1",
        apiBaseUrl: "https://api.github.com",
        clientId: "cid",
        clientSecret: "csec",
        accessToken: "ghu_tok",
        targetId: 42,
      })
      .catch((e: Error) => e);
    expect(scopeBadErr).toBeInstanceOf(Error);
    expect((scopeBadErr as Error).name).not.toBe("SyntaxError");
    expect((scopeBadErr as Error).message).toBe(
      "GitHub user token conn-1: scoped-token response contained no token",
    );
    expect((scopeBadErr as Error).message).not.toContain(shortMarker);

    const { engine: readFail } = makeEngine(() =>
      jsonResponse({ message: `read error ${marker}` }, 403),
    );
    const readErr = await readFail
      .readInstallation({
        id: "template:github-app",
        appId: "123456",
        installationId: "987654",
        privateKeyPem: PRIVATE_KEY_PEM,
        apiBaseUrl: "https://api.github.com",
      })
      .catch((e: Error & { userMessage?: string }) => e);
    expect(readErr).toBeInstanceOf(Error);
    expect((readErr as Error).message).not.toContain(marker);
    expect(
      (readErr as { userMessage?: string }).userMessage ?? "",
    ).not.toContain(marker);

    const { engine: listRepoFail } = makeEngine((call) => {
      if (call.url.endsWith("/app/installations/987654")) {
        return jsonResponse(
          { permissions: {}, repository_selection: "selected" },
          200,
        );
      }
      if (call.url.includes("/access_tokens")) {
        return jsonResponse({ token: "ghs_probe" });
      }
      return new Response(`repo-list ${marker}`, { status: 403 });
    });
    const readInfo = await listRepoFail.readInstallation({
      id: "template:github-app",
      appId: "123456",
      installationId: "987654",
      privateKeyPem: PRIVATE_KEY_PEM,
      apiBaseUrl: "https://api.github.com",
    });
    expect(readInfo.repositoriesUnavailable).toContain("403");
    expect(readInfo.repositoriesUnavailable).not.toContain(marker);

    const { engine: userInstFail } = makeEngine(
      () => new Response(`inst-list ${marker}`, { status: 401 }),
    );
    const userInstErr = await userInstFail
      .listUserInstallationAccounts({
        id: "conn-1",
        apiBaseUrl: "https://api.github.com",
        accessToken: "ghu_tok",
      })
      .catch((e: Error) => e);
    expect(userInstErr).toBeInstanceOf(Error);
    expect((userInstErr as Error).message).toContain("401");
    expect((userInstErr as Error).message).not.toContain(marker);

    const { engine: userRepoFail } = makeEngine((call) =>
      call.url.includes("/repositories")
        ? new Response(`user-repo ${marker}`, { status: 403 })
        : jsonResponse(
            {
              installations: [
                {
                  id: 100,
                  target_id: 42,
                  account: { id: 42, login: "acme" },
                },
              ],
            },
            200,
          ),
    );
    const probe = await userRepoFail.readUserInstallations({
      id: "conn-1",
      apiBaseUrl: "https://api.github.com",
      accessToken: "ghu_tok",
    });
    expect(probe.installations[0]?.repositoriesUnavailable).toContain("403");
    expect(probe.installations[0]?.repositoriesUnavailable).not.toContain(
      marker,
    );
  });

  // TEST_SCENARIO: a GitHub Enterprise base URL carrying embedded credentials and a path or query is reported only as its host when unreachable.
  it("redacts credentials, path, query and raw error text from an unreachable GitHub Enterprise base URL", async () => {
    const { engine } = makeEngine(() => {
      throw new TypeError(
        "fetch failed for https://ghe-user:ghe-secret-pw@ghe.example.com/api/v3?k=v",
      );
    });
    const err = await engine
      .mintInstallationToken({
        id: "connection:conn-1:github-enterprise-app",
        appId: "123456",
        installationId: "987654",
        privateKeyPem: PRIVATE_KEY_PEM,
        apiBaseUrl: "https://ghe-user:ghe-secret-pw@ghe.example.com/api/v3?k=v",
      })
      .catch((e: Error) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(GHE_UNREACHABLE);
    expect((err as Error).message).not.toContain("ghe-user");
    expect((err as Error).message).not.toContain("ghe-secret-pw");
    expect((err as Error).message).not.toContain("/api/v3");
    expect((err as Error).message).not.toContain("k=v");

    const baseUrl = "https://ghe-user:ghe-secret-pw@ghe.example.com/api/v3?k=v";
    const scopedErr = await engine
      .scopeUserToken({
        id: "conn-1",
        apiBaseUrl: baseUrl,
        clientId: "cid",
        clientSecret: "csec",
        accessToken: "ghu_tok",
        targetId: 42,
      })
      .catch((e: Error) => e);
    expect((scopedErr as Error).message).toBe(GHE_UNREACHABLE);

    const listAccountsErr = await engine
      .listUserInstallationAccounts({
        id: "conn-1",
        apiBaseUrl: baseUrl,
        accessToken: "ghu_tok",
      })
      .catch((e: Error) => e);
    expect((listAccountsErr as Error).message).toBe(GHE_UNREACHABLE);

    const { engine: repoFetchReject } = makeEngine((call) => {
      if (call.url.includes("/repositories")) {
        throw new TypeError(`fetch failed for ${baseUrl}`);
      }
      return jsonResponse(
        {
          installations: [
            { id: 100, target_id: 42, account: { id: 42, login: "acme" } },
          ],
        },
        200,
      );
    });
    const repoErr = await repoFetchReject
      .readUserInstallations({
        id: "conn-1",
        apiBaseUrl: baseUrl,
        accessToken: "ghu_tok",
      })
      .catch((e: Error) => e);
    expect((repoErr as Error).message).toBe(GHE_UNREACHABLE);
  });
});
