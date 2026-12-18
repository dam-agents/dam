import type { PlatformLineAddress, QueuedPrompt } from "api-server-api";

import type { AcpUpdate, FrameMeta } from "../../acp/types.js";

const BYTES_CAP = 20 * 1024 * 1024;

export interface CachedLine {
  update: AcpUpdate;
  frame: FrameMeta;
}

export type LineAddress = PlatformLineAddress;

interface Entry {
  lines: CachedLine[];
  bytes: number;
}

const entries = new Map<string, Entry>();
const queues = new Map<string, QueuedPrompt[]>();
const epochs = new Map<string, number>();
let totalBytes = 0;

const keyOf = (agentId: string, sessionId: string) => `${agentId}:${sessionId}`;

function sizeOfLine({ update }: CachedLine): number {
  const content = (update as { content?: { text?: unknown } }).content;
  return typeof content?.text === "string" ? content.text.length + 128 : 384;
}

function sizeOf(lines: readonly CachedLine[]): number {
  let bytes = 0;
  for (const line of lines) bytes += sizeOfLine(line);
  return bytes;
}

function drop(key: string): void {
  const entry = entries.get(key);
  if (!entry) return;
  entries.delete(key);
  totalBytes -= entry.bytes;
}

function store(key: string, lines: CachedLine[]): void {
  drop(key);
  const bytes = sizeOf(lines);
  if (lines.length === 0 || bytes > BYTES_CAP) return;
  entries.set(key, { lines, bytes });
  totalBytes += bytes;
  for (const oldest of entries.keys()) {
    if (totalBytes <= BYTES_CAP) break;
    drop(oldest);
  }
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The lines of a Session up to the last one the
 * runtime gave an Address, and that Address. Every line before an addressed
 * one is whole; the lines after it, a reply still streaming, come again with
 * a catch-up from that Address, so a client that keeps only these never draws
 * a reply twice.
 */
export function wholeLines(
  lines: readonly CachedLine[],
): { lines: CachedLine[]; address: LineAddress } | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const address = lines[i]!.frame.address;
    if (address) return { lines: lines.slice(0, i + 1), address };
  }
  return null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A Session's lines with a page of older history
 * put in front, in place of the marker that named the page's cursor.
 */
export function withOlderPage(
  lines: readonly CachedLine[],
  before: string,
  page: readonly CachedLine[],
): CachedLine[] {
  const rest = lines.filter(
    ({ update }) =>
      !(
        update.sessionUpdate === "platform_clipped_replay" &&
        update.older === before
      ),
  );
  return [...page, ...rest];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The browser's copy of the Sessions it showed in
 * this tab, kept as the lines the runtime sent, each with its address in the
 * Session's Replay Log, so returning to one draws its conversation at once
 * and the load then asks only for what follows the last whole line it holds.
 * A line with an address means every line before it is whole; the lines after
 * the last one, a reply still streaming, come again with the catch-up, so
 * nothing is drawn twice and nothing is guessed. It is capped near 20 MB of
 * text across Sessions, the least recently shown one going first. It lives in
 * memory only: a page reload or a sign-out starts it empty, and nothing of a
 * conversation is written to browser storage. Forgetting a Session moves its
 * epoch on, so a write planned before the forget is refused rather than
 * putting a deleted or reset copy back. It also keeps each Session's last
 * known waiting prompts, from its last load answer or queue change, so a
 * return shows a prompt that waits at the bottom at once, before the load
 * answers.
 */
export const sessionCache = {
  read(agentId: string, sessionId: string): CachedLine[] | null {
    const key = keyOf(agentId, sessionId);
    const entry = entries.get(key);
    if (!entry) return null;
    entries.delete(key);
    entries.set(key, entry);
    return entry.lines;
  },

  whole(
    agentId: string,
    sessionId: string,
  ): { lines: CachedLine[]; address: LineAddress } | null {
    const lines = entries.get(keyOf(agentId, sessionId))?.lines;
    return lines ? wholeLines(lines) : null;
  },

  epoch(agentId: string, sessionId: string): number {
    return epochs.get(keyOf(agentId, sessionId)) ?? 0;
  },

  replace(
    agentId: string,
    sessionId: string,
    lines: CachedLine[],
    epoch?: number,
  ): void {
    const key = keyOf(agentId, sessionId);
    if (epoch !== undefined && epoch !== (epochs.get(key) ?? 0)) return;
    store(key, lines);
  },

  append(agentId: string, sessionId: string, line: CachedLine): void {
    const entry = entries.get(keyOf(agentId, sessionId));
    if (!entry) return;
    entry.lines.push(line);
    const bytes = sizeOfLine(line);
    entry.bytes += bytes;
    totalBytes += bytes;
  },

  prependPage(
    agentId: string,
    sessionId: string,
    before: string,
    page: CachedLine[],
  ): void {
    const key = keyOf(agentId, sessionId);
    const entry = entries.get(key);
    if (!entry) return;
    store(key, withOlderPage(entry.lines, before, page));
  },

  queueOf(agentId: string, sessionId: string): QueuedPrompt[] {
    return queues.get(keyOf(agentId, sessionId)) ?? [];
  },

  keepQueue(agentId: string, sessionId: string, items: QueuedPrompt[]): void {
    const key = keyOf(agentId, sessionId);
    if (items.length === 0) queues.delete(key);
    else queues.set(key, items);
  },

  forget(agentId: string, sessionId: string): void {
    const key = keyOf(agentId, sessionId);
    drop(key);
    queues.delete(key);
    epochs.set(key, (epochs.get(key) ?? 0) + 1);
  },

  clear(): void {
    entries.clear();
    queues.clear();
    totalBytes = 0;
  },
};
