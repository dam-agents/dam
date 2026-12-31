import crypto from "node:crypto";
import type {
  GitHubAppInstallationAccount,
  GitHubAppInstallations,
  GitHubUserTokenInstallation,
  GitHubUserTokenProbe,
} from "api-server-api";
import { hasErrorCode } from "../../../core/retry-unreachable.js";
import { OAuthTokenEndpointError } from "./oauth-engine.js";
import { outboundFetch } from "./outbound-fetch.js";
import { RefusedTarget } from "./refused-target.js";
import { displayLabel } from "./github-identity.js";

export interface GitHubAppTokenSet {
  accessToken: string;
  expiresAt: number;
}

export interface MintInstallationTokenOpts {
  id: string;
  appId: string;
  installationId: string;
  privateKeyPem: string;
  apiBaseUrl: string;
  repositories?: string[];
  repositoryIds?: number[];
  permissions?: Record<string, string>;
}

export interface ReadInstallationOpts {
  id: string;
  appId: string;
  installationId: string;
  privateKeyPem: string;
  apiBaseUrl: string;
}

export interface DescribeInstallationTokenOpts extends ReadInstallationOpts {
  accessToken: string;
}

export interface GitHubAppTokenOwner {
  appSlug?: string;
  accountLogin?: string;
  repositories?: string[];
  repositoriesTruncated?: boolean;
}

export interface RevokeInstallationTokenOpts {
  apiBaseUrl: string;
  accessToken: string;
}

export interface GitHubAppInstallationInfo {
  permissions: Record<string, string>;
  repositories: { id: number; name: string }[];
  repositorySelection: "all" | "selected";
  accountLogin?: string;
  repositoriesUnavailable?: string;
  repositoriesTruncated?: boolean;
}

export interface ScopeUserTokenOpts {
  id: string;
  apiBaseUrl: string;
  clientId: string;
  clientSecret: string;
  accessToken: string;
  targetId: number;
  repositoryIds?: number[];
  permissions?: Record<string, string>;
}

export interface GitHubUserTokenSet {
  accessToken: string;
  expiresAt?: number;
  accountLogin?: string;
}

export interface ReadUserInstallationsOpts {
  id: string;
  apiBaseUrl: string;
  accessToken: string;
}

export interface GitHubAppEngine {
  mintInstallationToken(
    opts: MintInstallationTokenOpts,
  ): Promise<GitHubAppTokenSet>;
  readInstallation(
    opts: ReadInstallationOpts,
  ): Promise<GitHubAppInstallationInfo>;
  describeInstallationToken(
    opts: DescribeInstallationTokenOpts,
  ): Promise<GitHubAppTokenOwner>;
  revokeInstallationToken(opts: RevokeInstallationTokenOpts): Promise<void>;
  scopeUserToken(opts: ScopeUserTokenOpts): Promise<GitHubUserTokenSet>;
  readUserInstallations(
    opts: ReadUserInstallationsOpts,
  ): Promise<GitHubUserTokenProbe>;
  listUserInstallationAccounts(
    opts: ReadUserInstallationsOpts,
  ): Promise<GitHubAppInstallations>;
}

export interface CreateGitHubAppEngineOptions {
  now?: () => number;
  fetchImpl?: typeof fetch;
  userAgent?: string;
}

const GITHUB_APP_DEFAULT_TTL_SECONDS = 3600;

const JWT_LIFETIME_SECONDS = 600;
const JWT_CLOCK_SKEW_SECONDS = 60;

interface InstallationTokenResponse {
  token?: string;
  expires_at?: string;
}

interface InstallationResponse {
  app_slug?: string;
  permissions?: Record<string, string>;
  repository_selection?: string;
  account?: { login?: string };
}

interface InstallationRepositoriesResponse {
  total_count?: number;
  repositories?: { id?: number; name?: string }[];
}

interface ScopedTokenResponse {
  token?: string;
  expires_at?: string | null;
  installation?: { account?: { login?: string } } | null;
}

interface UserInstallationResponse {
  id?: number;
  target_id?: number;
  target_type?: string;
  account?: {
    id?: number;
    login?: string;
    avatar_url?: string;
    type?: string;
  } | null;
  permissions?: Record<string, string>;
  repository_selection?: string;
  suspended_at?: string | null;
}

interface UserInstallationsResponse {
  installations?: UserInstallationResponse[];
}

interface UserInstallationEntry {
  installationId: number;
  targetId: number;
  accountLogin: string;
  raw: UserInstallationResponse;
}

const REPOS_PER_PAGE = 100;
const MAX_REPO_PAGES = 5;
const MAX_INSTALLATION_PAGES = 3;

function repositorySelectionOf(
  installation: Pick<UserInstallationResponse, "repository_selection">,
): "all" | "selected" {
  return installation.repository_selection === "all" ? "all" : "selected";
}

function httpsUrlOf(value: string | undefined): string | undefined {
  if (!value || value.length > 2048) return undefined;
  try {
    return new URL(value).protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
}

const NAME_NOT_FOUND = new Set(["ENOTFOUND"]);

function sanitizedHost(raw: string): string {
  try {
    const url = new URL(raw);
    return url.host !== "" ? url.host : "the configured host";
  } catch {
    return "the configured host";
  }
}

function statusPageAdvice(host: string): string {
  return host === "api.github.com"
    ? "check https://www.githubstatus.com"
    : "check the server's status page";
}

function unreachableGitHubMessage(apiBaseUrl: string, err: unknown): string {
  const host = sanitizedHost(apiBaseUrl);
  const advice = `try again later, and ${statusPageAdvice(host)}`;
  return hasErrorCode(err, NAME_NOT_FOUND)
    ? `Couldn't find the GitHub server at ${host}: the host name doesn't resolve. Check the host name. If it is right, the server may be down: ${advice}.`
    : `Couldn't connect to the GitHub server at ${host}. The problem is the connection to that server, not your setup. To fix it, ${advice}.`;
}

async function reachGitHub(
  apiBaseUrl: string,
  request: () => Promise<Response>,
): Promise<Response> {
  try {
    return await request();
  } catch (err) {
    if (err instanceof RefusedTarget) throw err;
    throw new Error(unreachableGitHubMessage(apiBaseUrl, err));
  }
}

function githubErrorMessage(body: string): string {
  try {
    const json = JSON.parse(body) as { message?: unknown };
    if (typeof json.message === "string") return json.message.trim();
  } catch {}
  return body.trim().slice(0, 200);
}

export function describeAppRejection(
  status: number,
  body: string,
  input: { appId: string; installationId: string; scoped: boolean },
): string | undefined {
  const message = githubErrorMessage(body);
  if (status === 404 && /integration not found/i.test(message)) {
    return `The App ID is wrong: GitHub has no app with App ID ${input.appId}. Copy the App ID from the app's settings page (Settings → Developer settings → GitHub Apps → your app → General).`;
  }
  if (status === 404) {
    return `The Installation ID is wrong: the app with App ID ${input.appId} has no installation ${input.installationId}. Install the app on your organization or account first, then copy the number at the end of the installation's URL (…/settings/installations/<id>).`;
  }
  if (status === 401 && /\biss\b|issuer/i.test(message)) {
    return `The App ID is wrong: "${input.appId}" is not an App ID. The App ID is the number on the app's settings page (General → About), not the app's name.`;
  }
  if (status === 401 && /could not be decoded/i.test(message)) {
    return `The private key does not belong to the app with App ID ${input.appId}. Check the App ID, or generate a private key on that app's settings page (General → Private keys) and paste the whole .pem file.`;
  }
  if (status === 401) {
    return `GitHub rejected the app's credentials. Check that the App ID and the private key come from the same app, and that the key has not been deleted from it.`;
  }
  if (status === 403) {
    return `GitHub refused access to installation ${input.installationId}. Check that the installation is not suspended and that the app is still installed.`;
  }
  if (status === 422 && input.scoped) {
    return `GitHub refused the repositories or permissions this connection is limited to. Choose only repositories the installation can reach and permissions the app has been granted.`;
  }
  return undefined;
}

export function createGitHubAppEngine(
  opts?: CreateGitHubAppEngineOptions,
): GitHubAppEngine {
  const now = opts?.now ?? (() => Date.now());
  const fetchImpl = opts?.fetchImpl ?? outboundFetch;
  const userAgent = opts?.userAgent ?? "dam-agent-platform";

  function signAppJwt(
    id: string,
    appId: string,
    privateKeyPem: string,
  ): string {
    const nowSec = Math.floor(now() / 1000);
    const b64url = (obj: unknown): string =>
      Buffer.from(JSON.stringify(obj)).toString("base64url");
    const header = { alg: "RS256", typ: "JWT" };
    const payload = {
      iat: nowSec - JWT_CLOCK_SKEW_SECONDS,
      exp: nowSec + JWT_LIFETIME_SECONDS,
      iss: appId,
    };
    const signingInput = `${b64url(header)}.${b64url(payload)}`;
    let signature: Buffer;
    try {
      signature = crypto.sign(
        "RSA-SHA256",
        Buffer.from(signingInput),
        privateKeyPem,
      );
    } catch (err) {
      throw new Error(
        `GitHub App ${id}: could not sign the app JWT — check the private key is a valid PEM (${(err as Error).message})`,
      );
    }
    return `${signingInput}.${signature.toString("base64url")}`;
  }

  async function mintInstallationToken({
    id,
    appId,
    installationId,
    privateKeyPem,
    apiBaseUrl,
    repositories,
    repositoryIds,
    permissions,
  }: MintInstallationTokenOpts): Promise<GitHubAppTokenSet> {
    const jwt = signAppJwt(id, appId, privateKeyPem);
    const url = `${apiBaseUrl.replace(/\/+$/, "")}/app/installations/${encodeURIComponent(installationId)}/access_tokens`;
    const scope = {
      ...(repositoryIds?.length
        ? { repository_ids: repositoryIds }
        : repositories?.length
          ? { repositories }
          : {}),
      ...(permissions && Object.keys(permissions).length
        ? { permissions }
        : {}),
    };
    const scoped = Object.keys(scope).length > 0;
    const res = await reachGitHub(apiBaseUrl, () =>
      fetchImpl(url, {
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: `Bearer ${jwt}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": userAgent,
          ...(scoped ? { "Content-Type": "application/json" } : {}),
        },
        ...(scoped ? { body: JSON.stringify(scope) } : {}),
      }),
    );
    if (!res.ok) {
      const txt = await res.text();
      const clientRejected = res.status === 401 || res.status === 404;
      const scopeRejected = scoped && res.status === 422;
      const userMessage = describeAppRejection(res.status, txt, {
        appId,
        installationId,
        scoped,
      });
      throw new OAuthTokenEndpointError(
        `GitHub App ${id}: installation-token request failed — ${res.status}`,
        {
          status: res.status,
          ...(clientRejected ? { oauthError: "invalid_client" } : {}),
          ...(scopeRejected ? { oauthError: "invalid_grant" } : {}),
          ...(userMessage ? { userMessage } : {}),
        },
      );
    }
    const data = (await res
      .json()
      .catch(() => null)) as InstallationTokenResponse | null;
    if (!data?.token) {
      throw new Error(
        `GitHub App ${id}: installation-token response contained no token`,
      );
    }
    const fallback = Math.floor(now() / 1000) + GITHUB_APP_DEFAULT_TTL_SECONDS;
    const parsed = data.expires_at
      ? Math.floor(Date.parse(data.expires_at) / 1000)
      : fallback;
    return {
      accessToken: data.token,
      expiresAt: Number.isFinite(parsed) ? parsed : fallback,
    };
  }

  async function listRepositories(opts: {
    id: string;
    appId: string;
    installationId: string;
    privateKeyPem: string;
    apiBaseUrl: string;
    base: string;
    asApp: () => Record<string, string>;
  }): Promise<{
    repositories: { id: number; name: string }[];
    truncated: boolean;
  }> {
    const { accessToken } = await mintInstallationToken({
      id: opts.id,
      appId: opts.appId,
      installationId: opts.installationId,
      privateKeyPem: opts.privateKeyPem,
      apiBaseUrl: opts.apiBaseUrl,
    });
    const asInstallation = {
      ...opts.asApp(),
      Authorization: `Bearer ${accessToken}`,
    };
    try {
      const repositories: { id: number; name: string }[] = [];
      let truncated = false;
      for (let page = 1; page <= MAX_REPO_PAGES; page++) {
        const listed = await fetchImpl(
          `${opts.base}/installation/repositories?per_page=${REPOS_PER_PAGE}&page=${page}`,
          { headers: asInstallation },
        );
        if (!listed.ok) {
          await listed.body?.cancel();
          throw new OAuthTokenEndpointError(
            `GitHub App ${opts.id}: could not list the installation's repositories — ${listed.status}`,
            { status: listed.status },
          );
        }
        const body = (await listed
          .json()
          .catch(() => null)) as InstallationRepositoriesResponse | null;
        if (!body) {
          throw new OAuthTokenEndpointError(
            `GitHub App ${opts.id}: could not list the installation's repositories`,
            { status: listed.status },
          );
        }
        const batch = body.repositories ?? [];
        for (const repo of batch) {
          if (typeof repo.id === "number" && repo.name) {
            repositories.push({ id: repo.id, name: displayLabel(repo.name) });
          }
        }
        if (batch.length < REPOS_PER_PAGE) break;
        if (page === MAX_REPO_PAGES) truncated = true;
      }
      return { repositories, truncated };
    } finally {
      try {
        await fetchImpl(`${opts.base}/installation/token`, {
          method: "DELETE",
          redirect: "error",
          headers: asInstallation,
        });
      } catch {}
    }
  }

  async function readJson<T>(
    url: string,
    authorization: string,
  ): Promise<T | undefined> {
    try {
      const res = await fetchImpl(url, {
        headers: githubHeaders(authorization),
      });
      if (!res.ok) {
        await res.body?.cancel();
        return undefined;
      }
      return (await res.json()) as T;
    } catch {
      return undefined;
    }
  }

  async function describeInstallationToken({
    id,
    appId,
    installationId,
    privateKeyPem,
    apiBaseUrl,
    accessToken,
  }: DescribeInstallationTokenOpts): Promise<GitHubAppTokenOwner> {
    const base = apiBaseUrl.replace(/\/+$/, "");
    const [installation, listed] = await Promise.all([
      readJson<InstallationResponse>(
        `${base}/app/installations/${encodeURIComponent(installationId)}`,
        `Bearer ${signAppJwt(id, appId, privateKeyPem)}`,
      ),
      readJson<InstallationRepositoriesResponse>(
        `${base}/installation/repositories?per_page=${REPOS_PER_PAGE}`,
        `Bearer ${accessToken}`,
      ),
    ]);
    const repositories = listed?.repositories?.flatMap((repo) =>
      repo.name ? [displayLabel(repo.name)] : [],
    );
    return {
      ...(installation?.app_slug
        ? { appSlug: displayLabel(installation.app_slug) }
        : {}),
      ...(installation?.account?.login
        ? { accountLogin: displayLabel(installation.account.login) }
        : {}),
      ...(repositories ? { repositories } : {}),
      ...(repositories &&
      typeof listed?.total_count === "number" &&
      listed.total_count > repositories.length
        ? { repositoriesTruncated: true }
        : {}),
    };
  }

  async function revokeInstallationToken({
    apiBaseUrl,
    accessToken,
  }: RevokeInstallationTokenOpts): Promise<void> {
    try {
      const res = await fetchImpl(
        `${apiBaseUrl.replace(/\/+$/, "")}/installation/token`,
        {
          method: "DELETE",
          redirect: "error",
          headers: githubHeaders(`Bearer ${accessToken}`),
        },
      );
      await res.body?.cancel();
    } catch {}
  }

  function githubHeaders(authorization: string): Record<string, string> {
    return {
      Authorization: authorization,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": userAgent,
    };
  }

  async function scopeUserToken({
    id,
    apiBaseUrl,
    clientId,
    clientSecret,
    accessToken,
    targetId,
    repositoryIds,
    permissions,
  }: ScopeUserTokenOpts): Promise<GitHubUserTokenSet> {
    const url = `${apiBaseUrl.replace(/\/+$/, "")}/applications/${encodeURIComponent(clientId)}/token/scoped`;
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    const res = await reachGitHub(apiBaseUrl, () =>
      fetchImpl(url, {
        method: "POST",
        redirect: "error",
        headers: {
          ...githubHeaders(`Basic ${basic}`),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          access_token: accessToken,
          target_id: targetId,
          ...(repositoryIds?.length ? { repository_ids: repositoryIds } : {}),
          ...(permissions && Object.keys(permissions).length
            ? { permissions }
            : {}),
        }),
      }),
    );
    if (!res.ok) {
      await res.body?.cancel();
      const oauthError =
        res.status === 401
          ? "invalid_client"
          : res.status === 404 || res.status === 422
            ? "invalid_grant"
            : undefined;
      throw new OAuthTokenEndpointError(
        `GitHub user token ${id}: scoped-token request failed — ${res.status}`,
        { status: res.status, ...(oauthError ? { oauthError } : {}) },
      );
    }
    const data = (await res
      .json()
      .catch(() => null)) as ScopedTokenResponse | null;
    if (!data?.token) {
      throw new Error(
        `GitHub user token ${id}: scoped-token response contained no token`,
      );
    }
    const expiresAt = data.expires_at
      ? Math.floor(Date.parse(data.expires_at) / 1000)
      : undefined;
    const accountLogin = displayLabel(data.installation?.account?.login ?? "");
    return {
      accessToken: data.token,
      ...(expiresAt !== undefined && Number.isFinite(expiresAt)
        ? { expiresAt }
        : {}),
      ...(accountLogin ? { accountLogin } : {}),
    };
  }

  async function listUserInstallationRepositories(
    base: string,
    installationId: number,
    headers: Record<string, string>,
  ): Promise<
    Pick<
      GitHubUserTokenInstallation,
      "repositories" | "repositoriesTruncated" | "repositoriesUnavailable"
    >
  > {
    const repositories: { id: number; name: string }[] = [];
    for (let page = 1; page <= MAX_REPO_PAGES; page++) {
      const res = await reachGitHub(base, () =>
        fetchImpl(
          `${base}/user/installations/${installationId}/repositories?per_page=${REPOS_PER_PAGE}&page=${page}`,
          { headers },
        ),
      );
      if (!res.ok) {
        await res.body?.cancel();
        return {
          repositories: [],
          repositoriesUnavailable: `HTTP ${res.status}`,
        };
      }
      const body = (await res
        .json()
        .catch(() => null)) as InstallationRepositoriesResponse | null;
      if (!body) {
        return {
          repositories: [],
          repositoriesUnavailable: "invalid response",
        };
      }
      const batch = body.repositories ?? [];
      for (const repo of batch) {
        if (typeof repo.id === "number" && repo.name) {
          repositories.push({ id: repo.id, name: displayLabel(repo.name) });
        }
      }
      if (batch.length < REPOS_PER_PAGE) return { repositories };
    }
    return { repositories, repositoriesTruncated: true };
  }

  async function pageUserInstallations({
    id,
    apiBaseUrl,
    accessToken,
  }: ReadUserInstallationsOpts): Promise<{
    entries: UserInstallationEntry[];
    truncated: boolean;
  }> {
    const base = apiBaseUrl.replace(/\/+$/, "");
    const headers = githubHeaders(`Bearer ${accessToken}`);
    const entries: UserInstallationEntry[] = [];
    for (let page = 1; page <= MAX_INSTALLATION_PAGES; page++) {
      const res = await reachGitHub(apiBaseUrl, () =>
        fetchImpl(
          `${base}/user/installations?per_page=${REPOS_PER_PAGE}&page=${page}`,
          { headers },
        ),
      );
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(
          `GitHub user token ${id}: could not list the app installations this sign-in reaches — ${res.status}`,
        );
      }
      const body = (await res
        .json()
        .catch(() => null)) as UserInstallationsResponse | null;
      if (!body) {
        throw new Error(
          `GitHub user token ${id}: could not list the app installations this sign-in reaches`,
        );
      }
      const batch = body.installations ?? [];
      for (const inst of batch) {
        const targetId = inst.target_id ?? inst.account?.id;
        const accountLogin = displayLabel(inst.account?.login ?? "");
        if (typeof inst.id !== "number" || typeof targetId !== "number") {
          continue;
        }
        if (!accountLogin) continue;
        entries.push({
          installationId: inst.id,
          targetId,
          accountLogin,
          raw: inst,
        });
      }
      if (batch.length < REPOS_PER_PAGE) return { entries, truncated: false };
    }
    return { entries, truncated: true };
  }

  async function readUserInstallations(
    opts: ReadUserInstallationsOpts,
  ): Promise<GitHubUserTokenProbe> {
    const base = opts.apiBaseUrl.replace(/\/+$/, "");
    const headers = githubHeaders(`Bearer ${opts.accessToken}`);
    const { entries, truncated } = await pageUserInstallations(opts);
    const installations = await Promise.all(
      entries.map(async ({ installationId, targetId, accountLogin, raw }) => ({
        installationId,
        targetId,
        accountLogin,
        permissions: raw.permissions ?? {},
        repositorySelection: repositorySelectionOf(raw),
        ...(await listUserInstallationRepositories(
          base,
          installationId,
          headers,
        )),
      })),
    );
    return {
      installations,
      ...(truncated ? { installationsTruncated: true } : {}),
    };
  }

  async function listUserInstallationAccounts(
    opts: ReadUserInstallationsOpts,
  ): Promise<GitHubAppInstallations> {
    const { entries, truncated } = await pageUserInstallations(opts);
    const accounts = entries.map(
      ({ targetId, accountLogin, raw }): GitHubAppInstallationAccount => {
        const avatarUrl = httpsUrlOf(raw.account?.avatar_url);
        return {
          login: accountLogin,
          targetId,
          ...(raw.suspended_at ? { suspended: true as const } : {}),
          kind:
            (raw.account?.type ?? raw.target_type) === "Organization"
              ? "organization"
              : "user",
          repositorySelection: repositorySelectionOf(raw),
          ...(avatarUrl ? { avatarUrl } : {}),
        };
      },
    );
    return { accounts, ...(truncated ? { truncated: true } : {}) };
  }

  return {
    mintInstallationToken,
    describeInstallationToken,
    revokeInstallationToken,
    scopeUserToken,
    readUserInstallations,
    listUserInstallationAccounts,

    async readInstallation({
      id,
      appId,
      installationId,
      privateKeyPem,
      apiBaseUrl,
    }): Promise<GitHubAppInstallationInfo> {
      const base = apiBaseUrl.replace(/\/+$/, "");
      const jwt = signAppJwt(id, appId, privateKeyPem);
      const asApp = (): Record<string, string> => ({
        Authorization: `Bearer ${jwt}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": userAgent,
      });

      const res = await reachGitHub(apiBaseUrl, () =>
        fetchImpl(
          `${base}/app/installations/${encodeURIComponent(installationId)}`,
          { headers: asApp() },
        ),
      );
      if (!res.ok) {
        const txt = await res.text();
        const userMessage = describeAppRejection(res.status, txt, {
          appId,
          installationId,
          scoped: false,
        });
        throw new OAuthTokenEndpointError(
          `GitHub App ${id}: could not read the installation — ${res.status}`,
          { status: res.status, ...(userMessage ? { userMessage } : {}) },
        );
      }
      const info = (await res
        .json()
        .catch(() => null)) as InstallationResponse | null;
      if (!info) {
        throw new OAuthTokenEndpointError(
          `GitHub App ${id}: could not read the installation`,
          { status: res.status },
        );
      }
      const repositorySelection =
        info.repository_selection === "all" ? "all" : "selected";
      const permissions = info.permissions ?? {};
      const accountLogin = displayLabel(info.account?.login ?? "");

      let repositories: { id: number; name: string }[] = [];
      let repositoriesTruncated = false;
      let repositoriesUnavailable: string | undefined;
      try {
        const listed = await listRepositories({
          id,
          appId,
          installationId,
          privateKeyPem,
          apiBaseUrl,
          base,
          asApp,
        });
        repositories = listed.repositories;
        repositoriesTruncated = listed.truncated;
      } catch (err) {
        repositoriesUnavailable =
          err instanceof OAuthTokenEndpointError || err instanceof RefusedTarget
            ? err.message
            : "the list could not be read";
      }

      return {
        permissions,
        repositories,
        repositorySelection,
        ...(accountLogin ? { accountLogin } : {}),
        ...(repositoriesUnavailable ? { repositoriesUnavailable } : {}),
        ...(repositoriesTruncated ? { repositoriesTruncated: true } : {}),
      };
    },
  };
}
