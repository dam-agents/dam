import { afterEach, describe, expect, it, vi } from "vitest";
import { ok, err, type Result } from "../result.js";
import { createAuthService } from "../modules/auth/services/auth-service.js";
import {
  createAuthConfigProbe,
  type AuthConfigProbe,
  type AuthConfig,
} from "../modules/auth/infrastructure/auth-config-probe.js";
import type {
  OidcDiscovery,
  OidcMetadata,
} from "../modules/auth/infrastructure/oidc-discovery.js";
import type { DeviceFlowClient } from "../modules/auth/infrastructure/device-flow-client.js";
import type { TokenEndpointClient } from "../modules/auth/infrastructure/token-endpoint-client.js";
import type { RevokeClient } from "../modules/auth/infrastructure/revoke-client.js";
import type { BrowserOpener } from "../modules/auth/infrastructure/browser-opener.js";
import type {
  AuthStore,
  HostUrl,
} from "../modules/auth/infrastructure/auth-store.js";
import type { AuthEnvReader } from "../modules/auth/infrastructure/auth-env-reader.js";
import type { SavedTokenProvider } from "../modules/auth/services/token-provider.js";
import type { CompatService, ConfigService } from "../modules/cli/index.js";
import type {
  OidcDiscoveryError,
  TokenProviderError,
} from "../modules/auth/domain/errors.js";

const HOST: HostUrl = "http://api-server.test:4444";

function emptyStore(): AuthStore {
  const state = new Map();
  return {
    async read() {
      return ok(state);
    },
    async write(host, value) {
      state.set(host, value);
      return ok(undefined);
    },
    async remove(host) {
      state.delete(host);
      return ok(undefined);
    },
  };
}

function envReader(): AuthEnvReader {
  return { damToken: () => undefined };
}

function savedSession(
  result: Result<string, TokenProviderError> = ok("saved-access-token"),
): SavedTokenProvider {
  return {
    async getSavedAccessToken() {
      return result;
    },
  };
}

function unusedConfigService(): ConfigService {
  return {
    async getResolved() {
      return ok({ server: HOST });
    },
    async set() {
      return ok(undefined);
    },
  };
}

function compatVerdict(
  kind: "ok" | "behind-current" | "below-floor",
  serverMinClient = "0.0.0",
): CompatService {
  return {
    async check() {
      return ok({
        kind,
        localCli: "0.0.1",
        serverVersion: "1.0.0",
        serverMinClient,
        serverRecommendedClient: "1.0.0",
      } as never);
    },
  };
}

function compatProbeError(): CompatService {
  return {
    async check() {
      return err({
        kind: "probe-error",
        code: "network",
        message: "ECONNREFUSED",
      });
    },
  };
}

function authConfigProbeOk(): AuthConfigProbe {
  return {
    async probe() {
      return ok<AuthConfig>({
        issuer: "http://idp/realms/platform",
        clientId: "platform-ui",
        cliClientId: "platform-cli",
      });
    },
  };
}

const ORIGINAL_FETCH = globalThis.fetch;

function oidcOk(): OidcDiscovery {
  return {
    async discover() {
      return ok<OidcMetadata>({
        deviceAuthorizationEndpoint: "http://idp/device",
        tokenEndpoint: "http://idp/token",
        revocationEndpoint: "http://idp/revoke",
      });
    },
  };
}

function oidcMissingDeviceEndpoint(): OidcDiscovery {
  return {
    async discover(): Promise<Result<OidcMetadata, OidcDiscoveryError>> {
      return err({
        kind: "oidc-discovery",
        code: "missing-device-endpoint",
        message: "realm not configured for device grant",
      });
    },
  };
}

function deviceFlowUnused(): DeviceFlowClient {
  return {
    async authorize() {
      throw new Error(
        "device flow should not be called in pre-flight failures",
      );
    },
  };
}

function tokenClientUnused(): TokenEndpointClient {
  return {
    async exchangeDeviceCode() {
      throw new Error("token endpoint should not be called");
    },
    async refresh() {
      throw new Error("token endpoint should not be called");
    },
  };
}

function revokeUnused(): RevokeClient {
  return {
    async revoke() {
      throw new Error("revoke should not be called");
    },
  };
}

function browserUnused(): BrowserOpener {
  return {
    async open() {
      throw new Error("browser opener should not be called");
    },
  };
}

describe("auth-service.login pre-flight (claim 9: distinct error kinds)", () => {
  it("server unreachable (probe error) → preflight/server-unreachable", async () => {
    const svc = createAuthService({
      compatService: compatProbeError(),
      configService: unusedConfigService(),
      authConfigProbe: authConfigProbeOk(),
      oidcDiscovery: oidcOk(),
      deviceFlowClient: deviceFlowUnused(),
      tokenEndpointClient: tokenClientUnused(),
      revokeClient: revokeUnused(),
      browserOpener: browserUnused(),
      authStore: emptyStore(),
      authEnvReader: envReader(),
      savedTokenProvider: savedSession(),
    });

    const r = await svc.login({
      host: HOST,
      openBrowser: false,
      force: false,
      isTty: false,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe("preflight");
      if (r.error.kind === "preflight") {
        expect(r.error.reason).toBe("server-unreachable");
      }
    }
  });

  it("CLI below floor → below-floor error", async () => {
    const svc = createAuthService({
      compatService: compatVerdict("below-floor", "99.0.0"),
      configService: unusedConfigService(),
      authConfigProbe: authConfigProbeOk(),
      oidcDiscovery: oidcOk(),
      deviceFlowClient: deviceFlowUnused(),
      tokenEndpointClient: tokenClientUnused(),
      revokeClient: revokeUnused(),
      browserOpener: browserUnused(),
      authStore: emptyStore(),
      authEnvReader: envReader(),
      savedTokenProvider: savedSession(),
    });

    const r = await svc.login({
      host: HOST,
      openBrowser: false,
      force: false,
      isTty: false,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe("below-floor");
      if (r.error.kind === "below-floor") {
        expect(r.error.serverMinClient).toBe("99.0.0");
      }
    }
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("server missing cliClientId → preflight/discovery-failed (invalid auth config)", async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            issuer: "http://idp/realms/platform",
            clientId: "platform-ui",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    ) as typeof globalThis.fetch;

    const svc = createAuthService({
      compatService: compatVerdict("ok"),
      configService: unusedConfigService(),
      authConfigProbe: createAuthConfigProbe(),
      oidcDiscovery: oidcOk(),
      deviceFlowClient: deviceFlowUnused(),
      tokenEndpointClient: tokenClientUnused(),
      revokeClient: revokeUnused(),
      browserOpener: browserUnused(),
      authStore: emptyStore(),
      authEnvReader: envReader(),
      savedTokenProvider: savedSession(),
    });

    const r = await svc.login({
      host: HOST,
      openBrowser: false,
      force: false,
      isTty: false,
    });
    expect(r.ok).toBe(false);
    if (!r.ok && r.error.kind === "preflight") {
      expect(r.error.reason).toBe("discovery-failed");
      expect(r.error.detail).toContain("cliClientId");
    } else {
      expect.fail(
        `expected preflight/discovery-failed; got ${JSON.stringify(r)}`,
      );
    }
  });

  it("discovery missing device_authorization_endpoint → preflight/missing-device-endpoint", async () => {
    const svc = createAuthService({
      compatService: compatVerdict("ok"),
      configService: unusedConfigService(),
      authConfigProbe: authConfigProbeOk(),
      oidcDiscovery: oidcMissingDeviceEndpoint(),
      deviceFlowClient: deviceFlowUnused(),
      tokenEndpointClient: tokenClientUnused(),
      revokeClient: revokeUnused(),
      browserOpener: browserUnused(),
      authStore: emptyStore(),
      authEnvReader: envReader(),
      savedTokenProvider: savedSession(),
    });

    const r = await svc.login({
      host: HOST,
      openBrowser: false,
      force: false,
      isTty: false,
    });
    expect(r.ok).toBe(false);
    if (!r.ok && r.error.kind === "preflight") {
      expect(r.error.reason).toBe("missing-device-endpoint");
    } else {
      expect.fail(
        `expected preflight/missing-device-endpoint; got ${JSON.stringify(r)}`,
      );
    }
  });

  it("re-login on existing entry without --force, non-TTY → requires-force", async () => {
    const store = emptyStore();
    await store.write(HOST, {
      issuer: "x",
      username: "u",
      sub: "s",
      cliClientId: "platform-cli",
      accessToken: "a",
      refreshToken: "r",
      expiresAt: new Date("2099-01-01"),
    });
    const svc = createAuthService({
      compatService: compatVerdict("ok"),
      configService: unusedConfigService(),
      authConfigProbe: authConfigProbeOk(),
      oidcDiscovery: oidcOk(),
      deviceFlowClient: deviceFlowUnused(),
      tokenEndpointClient: tokenClientUnused(),
      revokeClient: revokeUnused(),
      browserOpener: browserUnused(),
      authStore: store,
      authEnvReader: envReader(),
      savedTokenProvider: savedSession(),
    });

    const r = await svc.login({
      host: HOST,
      openBrowser: false,
      force: false,
      isTty: false,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("requires-force");
  });
});

function deviceFlowApproves(): DeviceFlowClient {
  return {
    async authorize() {
      return ok({
        deviceCode: "dc",
        userCode: "UC",
        verificationUri: "http://idp/device",
        expiresIn: 600,
        interval: 1,
      });
    },
  };
}

function tokenEndpointIssues(refreshToken: string): TokenEndpointClient {
  return {
    ...tokenClientUnused(),
    async exchangeDeviceCode() {
      return ok({
        kind: "success",
        access_token: "x.e30.y",
        refresh_token: refreshToken,
        expires_in: 300,
        token_type: "Bearer",
      });
    },
  };
}

function savedAuth(expiresAt: Date) {
  return {
    issuer: "http://idp/realms/platform",
    username: "alice",
    sub: "alice-sub",
    cliClientId: "platform-cli",
    accessToken: "old-access",
    refreshToken: "old-refresh",
    expiresAt,
  };
}

describe("auth-service.login over a saved session", () => {
  /**
   * TEST_SCENARIO: The saved sign-in expired long ago and its refresh token is
   * no longer accepted, so every other command says "session expired" and
   * sends the user to `dam auth login`. Without a terminal and without
   * `--force`, login must start the device flow and replace the dead session,
   * not refuse with "already logged in".
   */
  it("signs in again without --force when the saved session cannot be refreshed", async () => {
    const store = emptyStore();
    await store.write(HOST, savedAuth(new Date("2026-07-13T08:19:45Z")));
    const svc = createAuthService({
      compatService: compatVerdict("ok"),
      configService: unusedConfigService(),
      authConfigProbe: authConfigProbeOk(),
      oidcDiscovery: oidcOk(),
      deviceFlowClient: deviceFlowApproves(),
      tokenEndpointClient: tokenEndpointIssues("new-refresh"),
      revokeClient: revokeUnused(),
      browserOpener: browserUnused(),
      authStore: store,
      authEnvReader: envReader(),
      savedTokenProvider: savedSession(
        err({ kind: "session-expired", host: HOST }),
      ),
      sleepMs: async () => {},
    });

    const r = await svc.login({
      host: HOST,
      openBrowser: false,
      force: false,
      isTty: false,
    });

    expect(r.ok).toBe(true);
    const stored = await store.read();
    expect(stored.ok && stored.value.get(HOST)?.refreshToken).toBe(
      "new-refresh",
    );
  });

  /**
   * TEST_SCENARIO: The saved session could not be checked because the IdP
   * did not answer the refresh. Login does not refuse on a session it cannot
   * show to work; it goes on, and fails on its own if the IdP is still down.
   */
  it("does not refuse when the saved session cannot be checked", async () => {
    const store = emptyStore();
    await store.write(HOST, savedAuth(new Date("2026-07-13T08:19:45Z")));
    const svc = createAuthService({
      compatService: compatVerdict("ok"),
      configService: unusedConfigService(),
      authConfigProbe: authConfigProbeOk(),
      oidcDiscovery: oidcOk(),
      deviceFlowClient: deviceFlowApproves(),
      tokenEndpointClient: tokenEndpointIssues("new-refresh"),
      revokeClient: revokeUnused(),
      browserOpener: browserUnused(),
      authStore: store,
      authEnvReader: envReader(),
      savedTokenProvider: savedSession(
        err({ kind: "refresh-transient", host: HOST, reason: "ECONNRESET" }),
      ),
      sleepMs: async () => {},
    });

    const r = await svc.login({
      host: HOST,
      openBrowser: false,
      force: false,
      isTty: false,
    });

    expect(r.ok).toBe(true);
  });
});

/**
 * TEST_SCENARIO: The configured server permanently redirects to a new host,
 * and the user holds credentials for the old one. Login follows the redirect:
 * it skips the re-login prompt for the old host, stores the credentials under
 * the new host, and saves the new host as the server.
 */
describe("auth-service.login on a moved server", () => {
  it("logs in to the redirect target and saves it as the server", async () => {
    const NEW: HostUrl = "https://new.test/";
    const store = emptyStore();
    await store.write(HOST, {
      issuer: "x",
      username: "u",
      sub: "s",
      cliClientId: "platform-cli",
      accessToken: "a",
      refreshToken: "r",
      expiresAt: new Date("2099-01-01"),
    });
    const saved: string[] = [];
    const svc = createAuthService({
      compatService: compatVerdict("ok"),
      configService: {
        async getResolved() {
          return ok({ server: saved.at(-1) ?? HOST });
        },
        async set(_key, value) {
          saved.push(value);
          return ok(undefined);
        },
      },
      authConfigProbe: {
        async probe() {
          return ok<AuthConfig>({
            issuer: "http://idp/realms/platform",
            clientId: "platform-ui",
            cliClientId: "platform-cli",
            movedTo: NEW,
          });
        },
      },
      oidcDiscovery: oidcOk(),
      deviceFlowClient: {
        async authorize() {
          return ok({
            deviceCode: "dc",
            userCode: "UC",
            verificationUri: "http://idp/device",
            expiresIn: 600,
            interval: 1,
          });
        },
      },
      tokenEndpointClient: {
        ...tokenClientUnused(),
        async exchangeDeviceCode() {
          return ok({
            kind: "success",
            access_token: "x.e30.y",
            refresh_token: "rt",
            expires_in: 300,
            token_type: "Bearer",
          });
        },
      },
      revokeClient: revokeUnused(),
      browserOpener: browserUnused(),
      authStore: store,
      authEnvReader: envReader(),
      savedTokenProvider: savedSession(),
      sleepMs: async () => {},
    });

    const r = await svc.login({
      host: HOST,
      openBrowser: false,
      force: false,
      isTty: false,
    });

    expect(r.ok && r.value.host).toBe("https://new.test");
    expect(saved).toEqual(["https://new.test"]);
    const stored = await store.read();
    expect(
      stored.ok && stored.value.get("https://new.test")?.refreshToken,
    ).toBe("rt");
  });
});
describe("auth-service.logout", () => {
  it("idempotent on unknown host (alreadyLoggedOut: true)", async () => {
    const svc = createAuthService({
      compatService: compatVerdict("ok"),
      configService: unusedConfigService(),
      authConfigProbe: authConfigProbeOk(),
      oidcDiscovery: oidcOk(),
      deviceFlowClient: deviceFlowUnused(),
      tokenEndpointClient: tokenClientUnused(),
      revokeClient: revokeUnused(),
      browserOpener: browserUnused(),
      authStore: emptyStore(),
      authEnvReader: envReader(),
      savedTokenProvider: savedSession(),
    });

    const r = await svc.logout(HOST);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.alreadyLoggedOut).toBe(true);
      expect(r.value.revoked).toBe(false);
    }
  });

  it("revocation failure becomes a warning; local clear still succeeds", async () => {
    const store = emptyStore();
    await store.write(HOST, {
      issuer: "http://idp/realms/platform",
      username: "u",
      sub: "s",
      cliClientId: "platform-cli",
      accessToken: "a",
      refreshToken: "r",
      expiresAt: new Date("2099-01-01"),
    });
    const svc = createAuthService({
      compatService: compatVerdict("ok"),
      configService: unusedConfigService(),
      authConfigProbe: authConfigProbeOk(),
      oidcDiscovery: oidcOk(),
      deviceFlowClient: deviceFlowUnused(),
      tokenEndpointClient: tokenClientUnused(),
      revokeClient: {
        async revoke() {
          return err({ kind: "revoke-failed", reason: "idp down" });
        },
      },
      browserOpener: browserUnused(),
      authStore: store,
      authEnvReader: envReader(),
      savedTokenProvider: savedSession(),
    });

    const r = await svc.logout(HOST);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.revoked).toBe(false);
      expect(r.value.revokeWarning).toContain("idp down");
      expect(r.value.alreadyLoggedOut).toBe(false);
    }
    const after = await store.read();
    if (after.ok) expect(after.value.has(HOST)).toBe(false);
  });
});

describe("auth-service.status", () => {
  /**
   * TEST_SCENARIO: The active host's saved session expired and cannot be
   * refreshed. Status marks that entry as expired, so a reader does not have
   * to compare the `expires` date with the clock, and reports no valid
   * sign-in.
   */
  it("marks the active session expired when it cannot be refreshed", async () => {
    const store = emptyStore();
    await store.write(HOST, savedAuth(new Date("2026-07-13T08:19:45Z")));
    const svc = createAuthService({
      compatService: compatVerdict("ok"),
      configService: unusedConfigService(),
      authConfigProbe: authConfigProbeOk(),
      oidcDiscovery: oidcOk(),
      deviceFlowClient: deviceFlowUnused(),
      tokenEndpointClient: tokenClientUnused(),
      revokeClient: revokeUnused(),
      browserOpener: browserUnused(),
      authStore: store,
      authEnvReader: envReader(),
      savedTokenProvider: savedSession(
        err({ kind: "session-expired", host: HOST }),
      ),
    });

    const r = await svc.status();

    expect(r.ok && r.value.activeHostValid).toBe(false);
    expect(r.ok && r.value.entries.find((e) => e.isActive)?.session).toBe(
      "expired",
    );
  });

  /**
   * TEST_SCENARIO: The five-minute access token lapsed, but the refresh token
   * still works. Every other command refreshes it and runs, so status counts
   * the session as valid and shows the expiry of the refreshed token.
   */
  it("counts a lapsed access token that refreshes as a valid sign-in", async () => {
    const store = emptyStore();
    await store.write(HOST, savedAuth(new Date("2026-07-13T08:19:45Z")));
    const refreshedUntil = new Date("2099-01-01T00:00:00Z");
    const svc = createAuthService({
      compatService: compatVerdict("ok"),
      configService: unusedConfigService(),
      authConfigProbe: authConfigProbeOk(),
      oidcDiscovery: oidcOk(),
      deviceFlowClient: deviceFlowUnused(),
      tokenEndpointClient: tokenClientUnused(),
      revokeClient: revokeUnused(),
      browserOpener: browserUnused(),
      authStore: store,
      authEnvReader: envReader(),
      savedTokenProvider: {
        async getSavedAccessToken(host) {
          await store.write(host, {
            ...savedAuth(refreshedUntil),
            accessToken: "new-access",
          });
          return ok("new-access");
        },
      },
    });

    const r = await svc.status();

    expect(r.ok && r.value.activeHostValid).toBe(true);
    const active = r.ok ? r.value.entries.find((e) => e.isActive) : undefined;
    expect(active?.session).toBe("valid");
    expect(active?.expiresAt).toEqual(refreshedUntil);
  });

  /**
   * TEST_SCENARIO: The refresh could not reach the IdP, so status cannot tell
   * whether the session still works. It does not call the session expired;
   * it reports no valid sign-in and says why it could not check.
   */
  it("reports an unchecked session with the reason, not as expired", async () => {
    const store = emptyStore();
    await store.write(HOST, savedAuth(new Date("2026-07-13T08:19:45Z")));
    const svc = createAuthService({
      compatService: compatVerdict("ok"),
      configService: unusedConfigService(),
      authConfigProbe: authConfigProbeOk(),
      oidcDiscovery: oidcOk(),
      deviceFlowClient: deviceFlowUnused(),
      tokenEndpointClient: tokenClientUnused(),
      revokeClient: revokeUnused(),
      browserOpener: browserUnused(),
      authStore: store,
      authEnvReader: envReader(),
      savedTokenProvider: savedSession(
        err({ kind: "refresh-transient", host: HOST, reason: "ECONNRESET" }),
      ),
    });

    const r = await svc.status();

    expect(r.ok && r.value.activeHostValid).toBe(false);
    expect(r.ok && r.value.uncheckedReason).toBe("ECONNRESET");
    expect(r.ok && r.value.entries.find((e) => e.isActive)?.session).toBe(
      "unchecked",
    );
  });

  it("DAM_TOKEN set + active host → synthesizes an env-sourced entry", async () => {
    const svc = createAuthService({
      compatService: compatVerdict("ok"),
      configService: unusedConfigService(),
      authConfigProbe: authConfigProbeOk(),
      oidcDiscovery: oidcOk(),
      deviceFlowClient: deviceFlowUnused(),
      tokenEndpointClient: tokenClientUnused(),
      revokeClient: revokeUnused(),
      browserOpener: browserUnused(),
      authStore: emptyStore(),
      authEnvReader: { damToken: () => "env-token-value" },
      savedTokenProvider: savedSession(),
    });

    const r = await svc.status();
    expect(r.ok).toBe(true);
    if (r.ok) {
      const active = r.value.entries.find((e) => e.isActive);
      expect(active?.source).toBe("env");
      expect(r.value.activeHostValid).toBe(true);
    }
  });

  it("DAM_TOKEN shadows an existing file entry → hides file-backed metadata (review §2)", async () => {
    const store = emptyStore();
    await store.write(HOST, {
      issuer: "http://idp/realms/platform",
      username: "alice",
      sub: "alice-sub",
      cliClientId: "platform-cli",
      accessToken: "file-access",
      refreshToken: "file-refresh",
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    });
    const svc = createAuthService({
      compatService: compatVerdict("ok"),
      configService: unusedConfigService(),
      authConfigProbe: authConfigProbeOk(),
      oidcDiscovery: oidcOk(),
      deviceFlowClient: deviceFlowUnused(),
      tokenEndpointClient: tokenClientUnused(),
      revokeClient: revokeUnused(),
      browserOpener: browserUnused(),
      authStore: store,
      authEnvReader: { damToken: () => "env-token-value" },
      savedTokenProvider: savedSession(),
    });

    const r = await svc.status();
    expect(r.ok).toBe(true);
    if (r.ok) {
      const active = r.value.entries.find((e) => e.isActive);
      expect(active?.source).toBe("env");
      expect(active?.username).not.toBe("alice");
      expect(active?.issuer).not.toBe("http://idp/realms/platform");
      expect(active?.expiresAt).toBeUndefined();
    }
  });
});
