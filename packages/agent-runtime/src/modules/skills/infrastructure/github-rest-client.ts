import { createHash } from "node:crypto";
import * as path from "node:path";
import type {
  GitHubErrorBody,
  Result,
  SkillsDomainError,
} from "agent-runtime-api";
import { err, ok, parseGithubRepo } from "agent-runtime-api";

const GITHUB_API = "https://api.github.com";

const GET_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000];

const MAX_SKILL_FILE_BYTES = 1024 * 1024;

export const MAX_SUBTREE_REQUESTS = 200;

const MAX_LINK_HOPS = 16;

export interface DetectedOwnerRepo {
  owner: string;
  repo: string;
}

export function detectGithubOwnerRepo(
  gitUrl: string,
): DetectedOwnerRepo | null {
  return parseGithubRepo(gitUrl);
}

export interface RepoInfo {
  defaultBranch: string;
}

export interface CommitObject {
  sha: string;
}

export interface PublishFilesInput {
  files: { path: string; content: string; base64?: boolean }[];
  message: string;
  author: { name: string; email: string };
  branch: () => string;
  title: string;
  body: string;
}

export interface PullRequestState {
  state: "open" | "closed";
  draft: boolean;
  mergedAt: string | null;
}

export interface SubtreeFile {
  path: string;
  bytes: Uint8Array;
}

interface ContentsEntry {
  type: string;
  path: string;
  sha: string;
  size: number;
  download_url: string | null;
}

interface ContentsFile {
  type: string;
  content?: string;
  encoding?: string;
}

export interface ResolvedDir {
  path: string;
  hasManifest: boolean;
}

export interface GithubFetchOpts {
  withAuth?: boolean;
}

function repoPath(host: DetectedOwnerRepo): string {
  return `/repos/${encodeURIComponent(host.owner)}/${encodeURIComponent(host.repo)}`;
}

function encodePath(filePath: string): string {
  return filePath.split("/").map(encodeURIComponent).join("/");
}

export interface GitHubRestClient {
  getRepo: (
    host: DetectedOwnerRepo,
    opts?: GithubFetchOpts,
  ) => Promise<Result<RepoInfo, SkillsDomainError>>;
  getRef: (
    host: DetectedOwnerRepo,
    ref: string,
    opts?: GithubFetchOpts,
  ) => Promise<Result<CommitObject, SkillsDomainError>>;
  getCommitHead: (
    host: DetectedOwnerRepo,
    opts?: GithubFetchOpts,
  ) => Promise<Result<CommitObject, SkillsDomainError>>;
  getPullRequest: (
    host: DetectedOwnerRepo,
    number: number,
  ) => Promise<Result<PullRequestState, SkillsDomainError>>;
  getFileContent: (
    host: DetectedOwnerRepo,
    ref: string,
    filePath: string,
  ) => Promise<Result<string, SkillsDomainError>>;
  fetchTarball: (
    host: DetectedOwnerRepo,
    sha: string,
    opts?: GithubFetchOpts,
  ) => Promise<Result<Uint8Array, SkillsDomainError>>;
  resolveDir: (
    host: DetectedOwnerRepo,
    ref: string,
    dirPath: string,
    opts?: GithubFetchOpts,
  ) => Promise<Result<ResolvedDir, SkillsDomainError>>;
  fetchSubtree: (
    host: DetectedOwnerRepo,
    ref: string,
    dirPath: string,
    opts?: GithubFetchOpts,
    placeAt?: string,
  ) => Promise<Result<SubtreeFile[], SkillsDomainError>>;
  publishFiles: (
    host: DetectedOwnerRepo,
    input: PublishFilesInput,
  ) => Promise<Result<{ prUrl: string; branch: string }, SkillsDomainError>>;
}

type GithubFetch = (url: string, init: RequestInit) => Promise<Response>;

export function createGitHubRestClient(clientOpts: {
  token: () => string;
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string) => void;
}): GitHubRestClient {
  const { token } = clientOpts;
  const send = githubFetch(
    clientOpts.sleep ??
      ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
    clientOpts.log ?? (() => {}),
  );
  const json = <T>(
    method: "GET" | "POST",
    endpoint: string,
    body?: unknown,
    opts: GithubFetchOpts = {},
  ) => ghJson<T>(method, endpoint, token, send, body, opts);
  const bytes = (method: "GET", endpoint: string, opts: GithubFetchOpts = {}) =>
    ghBytes(method, endpoint, token, send, opts);
  return {
    async getRepo(host, opts) {
      const r = await json<{ default_branch: string }>(
        "GET",
        repoPath(host),
        undefined,
        opts,
      );
      if (!r.ok) return r;
      return ok({ defaultBranch: r.value.default_branch });
    },
    async getRef(host, ref, opts) {
      const r = await json<{ object: { sha: string } }>(
        "GET",
        `${repoPath(host)}/git/refs/heads/${encodeURIComponent(ref)}`,
        undefined,
        opts,
      );
      if (!r.ok) return r;
      return ok({ sha: r.value.object.sha });
    },
    async getCommitHead(host, opts) {
      const r = await json<{ sha: string }>(
        "GET",
        `${repoPath(host)}/commits/HEAD`,
        undefined,
        opts,
      );
      if (!r.ok) return r;
      return ok({ sha: r.value.sha });
    },
    async getPullRequest(host, number) {
      const r = await json<{
        state: string;
        draft?: boolean;
        merged_at?: string | null;
      }>("GET", `${repoPath(host)}/pulls/${number}`);
      if (!r.ok) return r;
      return ok({
        state:
          r.value.state === "closed" ? ("closed" as const) : ("open" as const),
        draft: r.value.draft ?? false,
        mergedAt: r.value.merged_at ?? null,
      });
    },
    async getFileContent(host, ref, filePath) {
      const r = await json<{ content?: string; encoding?: string }>(
        "GET",
        `${repoPath(host)}/contents/${encodePath(filePath)}?ref=${encodeURIComponent(ref)}`,
      );
      if (!r.ok) return r;
      if (
        typeof r.value.content !== "string" ||
        r.value.encoding !== "base64"
      ) {
        return err({
          kind: "SourceFetchFailed",
          source: `${host.owner}/${host.repo}`,
          detail: `no readable file content at ${filePath}@${ref}`,
        });
      }
      const buf = Buffer.from(r.value.content, "base64");
      if (buf.byteLength > MAX_SKILL_FILE_BYTES) {
        return err({
          kind: "SourceFetchFailed",
          source: `${host.owner}/${host.repo}`,
          detail: `${filePath} too large: ${buf.byteLength} bytes`,
        });
      }
      return ok(buf.toString("utf8"));
    },
    async fetchTarball(host, sha, opts) {
      return await bytes(
        "GET",
        `${repoPath(host)}/tarball/${encodeURIComponent(sha)}`,
        opts,
      );
    },
    async resolveDir(host, ref, dirPath, opts) {
      const fail = sourceFetchFailed(host);
      let hops = 0;
      const visit = async (
        p: string,
      ): Promise<Result<ResolvedDir, SkillsDomainError>> => {
        if (++hops > MAX_LINK_HOPS) {
          return fail(`${dirPath}@${ref} has too many symlinks to resolve`);
        }
        const r = await json<unknown>(
          "GET",
          contentsPath(host, ref, p),
          undefined,
          opts,
        );
        if (r.ok) {
          if (Array.isArray(r.value)) {
            const entries = r.value as ContentsEntry[];
            const hasManifest = entries.some(
              (e) => e.type === "file" && e.path === `${p}/SKILL.md`,
            );
            return ok({ path: p, hasManifest });
          }
          const target = symlinkTarget(p, r.value);
          return target === null
            ? fail(`${p}@${ref} is not a directory`)
            : visit(target);
        }
        const parentPath = path.posix.dirname(p);
        if (!isGithubNotFound(r) || parentPath === ".") return r;
        const parent = await visit(parentPath);
        if (!parent.ok || parent.value.path === parentPath) return r;
        return visit(
          path.posix.join(parent.value.path, path.posix.basename(p)),
        );
      };
      return visit(dirPath);
    },
    async fetchSubtree(host, ref, dirPath, opts, placeAt = dirPath) {
      const fail = sourceFetchFailed(host);
      const contents = (p: string) => contentsPath(host, ref, p);
      let requests = 0;
      const spend = (n: number) => {
        requests += n;
        return requests <= MAX_SUBTREE_REQUESTS;
      };
      const overBudget = () =>
        fail(
          `${dirPath}@${ref} needs more than ${MAX_SUBTREE_REQUESTS} requests to fetch`,
        );

      const files: SubtreeFile[] = [];
      const pending = [{ src: dirPath, dst: placeAt, viaLink: false }];
      while (pending.length > 0) {
        const { src, dst, viaLink } = pending.pop()!;
        if (!spend(1)) return overBudget();
        const listing = await json<unknown>(
          "GET",
          contents(src),
          undefined,
          opts,
        );
        if (!listing.ok) {
          if (viaLink && isGithubNotFound(listing)) continue;
          return listing;
        }
        if (!Array.isArray(listing.value)) {
          const target = symlinkTarget(src, listing.value);
          if (target !== null)
            pending.push({ src: target, dst, viaLink: true });
          else if (!viaLink) return fail(`${src}@${ref} is not a directory`);
          continue;
        }
        const blobs: { entry: ContentsEntry; dst: string }[] = [];
        for (const entry of listing.value as ContentsEntry[]) {
          const at = `${dst}/${path.posix.basename(entry.path)}`;
          if (entry.type === "dir" || entry.type === "symlink") {
            pending.push({
              src: entry.path,
              dst: at,
              viaLink: entry.type === "symlink",
            });
          } else if (entry.type === "file" && entry.download_url !== null) {
            blobs.push({ entry, dst: at });
          }
        }
        const oversize = blobs.find((b) => b.entry.size > MAX_SKILL_FILE_BYTES);
        if (oversize) {
          return fail(
            `${oversize.entry.path} too large: ${oversize.entry.size} bytes`,
          );
        }
        if (!spend(blobs.length)) return overBudget();
        const fetched = await Promise.all(
          blobs.map(async ({ entry, dst: at }) => {
            const r = await json<ContentsFile>(
              "GET",
              contents(entry.path),
              undefined,
              opts,
            );
            if (!r.ok) return r;
            if (
              r.value.type !== "file" ||
              typeof r.value.content !== "string" ||
              r.value.encoding !== "base64"
            ) {
              return ok(null);
            }
            const bytes = Buffer.from(r.value.content, "base64");
            if (bytes.byteLength > MAX_SKILL_FILE_BYTES) {
              return fail(`${entry.path} too large: ${bytes.byteLength} bytes`);
            }
            return ok(
              gitBlobSha(bytes) === entry.sha
                ? { path: at, bytes: new Uint8Array(bytes) }
                : null,
            );
          }),
        );
        for (const r of fetched) {
          if (!r.ok) return r;
          if (r.value) files.push(r.value);
        }
      }
      return ok(files);
    },
    async publishFiles(host, input) {
      const base = repoPath(host);
      const repoInfo = await json<{ default_branch: string }>("GET", base);
      if (!repoInfo.ok) return repoInfo;
      const defaultBranch = repoInfo.value.default_branch;

      const headRef = await json<{ object: { sha: string } }>(
        "GET",
        `${base}/git/refs/heads/${encodeURIComponent(defaultBranch)}`,
      );
      if (!headRef.ok) return headRef;
      const headSha = headRef.value.object.sha;

      const treeEntries: {
        path: string;
        mode: "100644";
        type: "blob";
        sha: string;
      }[] = [];
      for (const f of input.files) {
        const blob = await json<{ sha: string }>("POST", `${base}/git/blobs`, {
          content: f.content,
          encoding: f.base64 ? "base64" : "utf-8",
        });
        if (!blob.ok) return blob;
        treeEntries.push({
          path: f.path,
          mode: "100644",
          type: "blob",
          sha: blob.value.sha,
        });
      }

      const tree = await json<{ sha: string }>("POST", `${base}/git/trees`, {
        base_tree: headSha,
        tree: treeEntries,
      });
      if (!tree.ok) return tree;

      const commit = await json<{ sha: string }>(
        "POST",
        `${base}/git/commits`,
        {
          message: input.message,
          tree: tree.value.sha,
          parents: [headSha],
          author: input.author,
        },
      );
      if (!commit.ok) return commit;

      const branch = input.branch();
      const refRes = await json<unknown>("POST", `${base}/git/refs`, {
        ref: `refs/heads/${branch}`,
        sha: commit.value.sha,
      });
      if (!refRes.ok) return refRes;

      const pr = await json<{ html_url: string }>("POST", `${base}/pulls`, {
        title: input.title,
        body: input.body,
        head: branch,
        base: defaultBranch,
      });
      if (!pr.ok) return pr;

      return ok({ prUrl: pr.value.html_url, branch });
    },
  };
}

function contentsPath(
  host: DetectedOwnerRepo,
  ref: string,
  filePath: string,
): string {
  return `${repoPath(host)}/contents/${encodePath(filePath)}?ref=${encodeURIComponent(ref)}`;
}

function sourceFetchFailed(host: DetectedOwnerRepo) {
  return (detail: string) =>
    err<SkillsDomainError>({
      kind: "SourceFetchFailed",
      source: `${host.owner}/${host.repo}`,
      detail,
    });
}

export function isGithubNotFound(
  res: Result<unknown, SkillsDomainError>,
): boolean {
  return (
    !res.ok &&
    res.error.kind === "UpstreamGitHubError" &&
    res.error.status === 404
  );
}

export async function anonymousFirst<T>(
  call: (opts: GithubFetchOpts) => Promise<Result<T, SkillsDomainError>>,
): Promise<Result<T, SkillsDomainError>> {
  const anonymous = await call({ withAuth: false });
  return isGithubNotFound(anonymous) ? call({ withAuth: true }) : anonymous;
}

function symlinkTarget(linkPath: string, body: unknown): string | null {
  const link = body as { type?: string; target?: unknown };
  if (link?.type !== "symlink" || typeof link.target !== "string") return null;
  if (link.target.startsWith("/")) return null;
  const resolved = path.posix.normalize(
    path.posix.join(path.posix.dirname(linkPath), link.target),
  );
  return resolved === ".." || resolved.startsWith("../") ? null : resolved;
}

function gitBlobSha(bytes: Buffer): string {
  return createHash("sha1")
    .update(`blob ${bytes.byteLength}\0`)
    .update(bytes)
    .digest("hex");
}

function ghHeaders(
  withAuth: boolean,
  hasBody: boolean,
  token: () => string,
): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(withAuth ? { Authorization: `Bearer ${token()}` } : {}),
    ...(hasBody ? { "Content-Type": "application/json" } : {}),
  };
}

function githubFetch(
  sleep: (ms: number) => Promise<void>,
  log: (msg: string) => void,
): GithubFetch {
  return async (url, init) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fetch(url, init);
      } catch (e) {
        const delayMs = GET_RETRY_DELAYS_MS[attempt];
        if (init.method !== "GET" || delayMs === undefined) throw e;
        log(
          `${init.method} ${url}: ${errorDetail(e)}; retrying in ${delayMs}ms`,
        );
        await sleep(delayMs);
      }
    }
  };
}

async function ghJson<T>(
  method: "GET" | "POST",
  endpoint: string,
  token: () => string,
  send: GithubFetch,
  body?: unknown,
  opts: GithubFetchOpts = {},
): Promise<Result<T, SkillsDomainError>> {
  const withAuth = opts.withAuth ?? true;
  try {
    const res = await send(`${GITHUB_API}${endpoint}`, {
      method,
      headers: ghHeaders(withAuth, body !== undefined, token),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    if (!res.ok) {
      return err(toUpstreamError(method, endpoint, res.status, parsed));
    }
    return ok(parsed as T);
  } catch (e) {
    return err(toUnreachableError(method, endpoint, e));
  }
}

async function ghBytes(
  method: "GET",
  endpoint: string,
  token: () => string,
  send: GithubFetch,
  opts: GithubFetchOpts = {},
): Promise<Result<Uint8Array, SkillsDomainError>> {
  const withAuth = opts.withAuth ?? true;
  try {
    const res = await send(`${GITHUB_API}${endpoint}`, {
      method,
      headers: ghHeaders(withAuth, false, token),
    });
    if (!res.ok) {
      let parsed: unknown = null;
      const text = await res.text().catch(() => "");
      try {
        parsed = text ? JSON.parse(text) : text;
      } catch {
        parsed = text;
      }
      return err(toUpstreamError(method, endpoint, res.status, parsed));
    }
    return ok(new Uint8Array(await res.arrayBuffer()));
  } catch (e) {
    return err(toUnreachableError(method, endpoint, e));
  }
}

function errorDetail(e: unknown): string {
  return e instanceof Error
    ? e.cause instanceof Error
      ? `${e.message}: ${e.cause.message}`
      : e.message
    : String(e);
}

function toUnreachableError(
  method: string,
  path: string,
  e: unknown,
): SkillsDomainError {
  return { kind: "UpstreamUnreachable", method, path, detail: errorDetail(e) };
}

function toUpstreamError(
  method: string,
  path: string,
  status: number,
  body: unknown,
): SkillsDomainError {
  const parsedBody: GitHubErrorBody = isErrorBody(body) ? body : {};
  return {
    kind: "UpstreamGitHubError",
    method,
    path,
    status,
    body: parsedBody,
  };
}

function isErrorBody(value: unknown): value is GitHubErrorBody {
  return typeof value === "object" && value !== null;
}
