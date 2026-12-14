import { createServer, type Server } from "node:net";

import { expect, type Page } from "@playwright/test";

import type { ApiClient } from "./api-client.js";
import {
  baseUrl,
  keycloakClientId,
  keycloakRealm,
  keycloakUrl,
} from "./config.js";

export interface Account {
  username: string;
  password: string;
}

interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
}

const defaultKeycloakLoginLockPort = 47_319;

function keycloakLoginLockPortFromEnv(): number {
  const raw = process.env.PLATFORM_E2E_LOGIN_LOCK_PORT;
  if (raw === undefined || raw.trim() === "")
    return defaultKeycloakLoginLockPort;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(
      `PLATFORM_E2E_LOGIN_LOCK_PORT must be a TCP port from 1 to 65535, got "${raw}"`,
    );
  }
  return port;
}

const keycloakLoginLockPort = keycloakLoginLockPortFromEnv();
const keycloakLoginLockPollMs = 50;
const keycloakLoginLockWaitMs = 120_000;
const passwordGrantTimeoutMs = 30_000;
const defaultTokenMaxAgeMs = 60_000;
const baseOrigin = new URL(baseUrl).origin;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function listenOnLoginLockPort(): Promise<Server | undefined> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") resolve(undefined);
      else reject(err);
    });
    server.listen(
      { port: keycloakLoginLockPort, host: "127.0.0.1", exclusive: true },
      () => {
        server.unref();
        resolve(server);
      },
    );
  });
}

async function oneKeycloakLoginAtATime<T>(login: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + keycloakLoginLockWaitMs;
  let lock = await listenOnLoginLockPort();
  while (!lock) {
    if (Date.now() > deadline) {
      throw new Error(
        `no turn to log in to Keycloak after ${keycloakLoginLockWaitMs}ms: 127.0.0.1:${keycloakLoginLockPort} stayed taken`,
      );
    }
    await sleep(keycloakLoginLockPollMs);
    lock = await listenOnLoginLockPort();
  }
  const held = lock;
  try {
    return await login();
  } finally {
    await new Promise<void>((resolve) => held.close(() => resolve()));
  }
}

export async function getAccessToken(account: Account): Promise<string> {
  const url = `${keycloakUrl}/realms/${keycloakRealm}/protocol/openid-connect/token`;
  const res = await oneKeycloakLoginAtATime(() =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "password",
        client_id: keycloakClientId,
        username: account.username,
        password: account.password,
      }),
      signal: AbortSignal.timeout(passwordGrantTimeoutMs),
    }),
  );
  if (!res.ok) {
    throw new Error(
      `Keycloak token request failed for ${account.username}: ${res.status} ${await res.text()}`,
    );
  }
  const data = (await res.json()) as TokenResponse;
  return data.access_token;
}

/** UNIT_BOUNDARY_DESCRIPTION: a token minted from an account's password, reminted before Keycloak's access token expires, so a suite reads and writes through it for as long as it runs. */
export function tokenSource(
  account: Account,
  maxAgeMs = defaultTokenMaxAgeMs,
): () => Promise<string> {
  let token: Promise<string> | undefined;
  let mintedAt = 0;
  return () => {
    if (!token || Date.now() - mintedAt > maxAgeMs) {
      mintedAt = Date.now();
      token = getAccessToken(account);
      token.catch(() => {
        token = undefined;
      });
    }
    return token;
  };
}

/** UNIT_BOUNDARY_DESCRIPTION: fills Keycloak's sign-in form on the page, which must show it. By default waits for Keycloak to return to the app; pass waitForApp: false when staying on Keycloak (such as device-grant consent). */
export async function submitKeycloakLoginForm(
  page: Page,
  account: Account,
  { waitForApp = true }: { waitForApp?: boolean } = {},
): Promise<void> {
  await oneKeycloakLoginAtATime(async () => {
    await page.locator("#username").fill(account.username);
    await page.locator("#password").fill(account.password);
    await page
      .locator("#kc-form-login")
      .getByRole("button", { name: /sign in/i })
      .click();
    if (waitForApp) {
      await page.waitForURL(
        (url) =>
          url.origin === baseOrigin &&
          !url.pathname.startsWith("/auth/callback"),
      );
    } else {
      await expect(page.locator("#kc-form-login")).toBeHidden();
    }
  });
}

export async function acceptTerms(api: ApiClient): Promise<void> {
  const current = await api.terms.current.query();
  await api.terms.accept.mutate({ version: current.version });
}

/** UNIT_BOUNDARY_DESCRIPTION: signs in through Keycloak's page; a person who has accepted the Terms lands in the app, one who has not on the Terms page, where acceptTerms: false leaves them without accepting. */
export async function signInViaUi(
  page: Page,
  account: Account,
  { acceptTerms: shouldAcceptTerms = true }: { acceptTerms?: boolean } = {},
): Promise<void> {
  await page.goto(baseUrl);

  const usernameField = page.locator("#username");
  const termsButton = page.getByRole("button", {
    name: /I accept the Terms of Use/,
  });
  const appSidebar = page.getByTestId("app-sidebar");

  await expect(usernameField.or(termsButton).or(appSidebar)).toBeVisible();

  if (await usernameField.isVisible()) {
    await submitKeycloakLoginForm(page, account);
    await expect(termsButton.or(appSidebar)).toBeVisible();
  }

  if (!shouldAcceptTerms) {
    await expect(
      termsButton,
      `${account.username} was not asked for the Terms`,
    ).toBeVisible();
    return;
  }

  if (await termsButton.isVisible()) await termsButton.click();
  await expect(appSidebar).toBeVisible();
}
