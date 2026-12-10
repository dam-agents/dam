import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type BrowserInUse, isBlankAddress } from "agent-runtime-api";

const POLL_MS = 3_000;
const LIST_TIMEOUT_MS = 2_000;

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether the agent's browser has a page open,
 * read without launching it. The launcher (platform-browser) keeps Chromium's
 * pid and a copy of its DevTools port beside the profile; a pid that is gone
 * or no longer runs on this profile is a closed browser. The running browser's
 * own tab list then says whether any page tab shows an address that is not
 * blank. Every missing file, dead process or unanswered port reads as no page
 * open: the question is never put to agent-browser, whose every command may
 * start the browser.
 */
export async function readPageOpen(
  profileDir: string,
  fetchList: (url: string) => Promise<unknown> = fetchJson,
): Promise<boolean> {
  const pid = await firstLine(join(profileDir, ".platform-browser.pid"));
  if (!pid || !(await runsOnProfile(pid, profileDir))) return false;
  const port =
    (await firstLine(join(profileDir, ".platform-browser.port"))) ??
    (await firstLine(join(profileDir, "DevToolsActivePort")));
  if (!port || !/^\d+$/.test(port)) return false;
  const list = await fetchList(`http://127.0.0.1:${port}/json/list`).catch(
    () => null,
  );
  return Array.isArray(list) && list.some(isOpenPage);
}

function isOpenPage(target: unknown): boolean {
  if (typeof target !== "object" || target === null) return false;
  const { type, url } = target as { type?: unknown; url?: unknown };
  return type === "page" && typeof url === "string" && !isBlankAddress(url);
}

async function firstLine(path: string): Promise<string | null> {
  const text = await readFile(path, "utf8").catch(() => null);
  const line = text?.split("\n", 1)[0]?.trim();
  return line ? line : null;
}

async function runsOnProfile(pid: string, profileDir: string) {
  if (!/^\d+$/.test(pid)) return false;
  const cmdline = await readFile(`/proc/${pid}/cmdline`, "utf8").catch(
    () => null,
  );
  return (
    cmdline?.split("\0").includes(`--user-data-dir=${profileDir}`) ?? false
  );
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

export interface InUseWatch {
  watch(signal?: AbortSignal): AsyncIterable<BrowserInUse>;
  close(): void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: one poll of the browser's tabs shared by every
 * subscriber of the in-use report. It runs only while someone listens; each
 * listener gets the current answer once it is known, then only its changes.
 */
export function createInUseWatch(deps: {
  read: () => Promise<boolean>;
  pollMs?: number;
  log: (msg: string) => void;
}): InUseWatch {
  const listeners = new Set<(pageOpen: boolean) => void>();
  let known: boolean | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let polling = false;
  let closed = false;

  async function poll() {
    timer = null;
    if (polling || closed || listeners.size === 0) return;
    polling = true;
    const pageOpen = await deps.read().catch((e: Error) => {
      deps.log(`in use: ${e.message}`);
      return false;
    });
    polling = false;
    if (closed || listeners.size === 0) return;
    if (pageOpen !== known) {
      known = pageOpen;
      for (const listener of listeners) listener(pageOpen);
    }
    timer = setTimeout(() => void poll(), deps.pollMs ?? POLL_MS);
    timer.unref?.();
  }

  function stop() {
    if (timer) clearTimeout(timer);
    timer = null;
    known = null;
  }

  async function* watch(signal?: AbortSignal): AsyncGenerator<BrowserInUse> {
    let latest: boolean | null = known;
    let wake: (() => void) | null = null;
    const listener = (pageOpen: boolean) => {
      latest = pageOpen;
      wake?.();
    };
    const onAbort = () => wake?.();
    signal?.addEventListener("abort", onAbort);
    listeners.add(listener);
    if (listeners.size === 1) void poll();
    try {
      while (!signal?.aborted && !closed) {
        if (latest === null) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = null;
          continue;
        }
        const pageOpen: boolean = latest;
        latest = null;
        yield { pageOpen };
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      listeners.delete(listener);
      if (listeners.size === 0) stop();
    }
  }

  return {
    watch,
    close() {
      closed = true;
      stop();
      for (const listener of listeners) listener(false);
    },
  };
}
