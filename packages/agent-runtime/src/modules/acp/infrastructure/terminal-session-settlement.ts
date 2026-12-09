import { closeSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
  SessionMetadataStore,
  TerminalConversation,
} from "./session-metadata-store.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the one-time move of the Sessions the removed
 * terminal made into chats, run at start before anything reads the store.
 * A terminal ran the harness's own TUI, which kept the conversation in the
 * harness's own store: under the Session id for a harness that took the id it
 * was given, or under an id of its own, pinned in a file named by the Session
 * id (runtime-manifest `terminalSessionPins`), or in a log named by the
 * Session id whose first line holds that id (`terminalSessionLogs`). A
 * Session of a harness that pins or logs moves to the harness's id, where its
 * ACP side loads it; a pin goes, so the Session list no longer folds that id
 * back, and a log stays, since it is the conversation. One of a harness that
 * pins or logs but has neither never started a conversation, one of a
 * harness whose TUI kept no link to it (`terminalSessionsUnlinked`) cannot be
 * found, and one with no harness was a Shell; none holds anything to load
 * under its id, so they retire.
 * Every other Session stays under its id. All become chats, so a second start
 * finds nothing to move.
 */
export function settleTerminalSessions(deps: {
  store: SessionMetadataStore;
  pinsDirOf: (harness: string) => string | undefined;
  logsDirOf: (harness: string) => string | undefined;
  unlinked: (harness: string) => boolean;
  log: (msg: string) => void;
}): void {
  const used: string[] = [];
  const settled = deps.store.settleTerminalSessions(
    (harness, sessionId): TerminalConversation => {
      if (deps.unlinked(harness)) return { kind: "none" };
      const pins = deps.pinsDirOf(harness);
      if (pins !== undefined) {
        const pin = join(pins, sessionId);
        const id = pinnedId(pin);
        if (id === undefined) return { kind: "none" };
        used.push(pin);
        return { kind: "harness-id", id };
      }
      const logs = deps.logsDirOf(harness);
      if (logs !== undefined) {
        const id = loggedId(join(logs, `${sessionId}.jsonl`));
        if (id === undefined) return { kind: "none" };
        return id === sessionId
          ? { kind: "same-id" }
          : { kind: "harness-id", id };
      }
      return { kind: "same-id" };
    },
  );
  for (const pin of used) {
    try {
      rmSync(pin, { force: true });
    } catch (e) {
      deps.log(`could not remove the terminal pin ${pin}: ${String(e)}`);
    }
  }
  const { moved, kept, retired } = settled;
  if (moved.length + kept.length + retired.length === 0) return;
  const movedList = moved.map((m) => `${m.from}→${m.to}`).join(", ");
  deps.log(
    `terminal sessions settled as chats: ${moved.length} moved to the harness's id${moved.length > 0 ? ` (${movedList})` : ""}, ${kept.length} kept, ${retired.length} retired with nothing to load`,
  );
}

function pinnedId(pin: string): string | undefined {
  try {
    const id = readFileSync(pin, "utf8").trim();
    return id === "" ? undefined : id;
  } catch {
    return undefined;
  }
}

const LOG_HEAD_BYTES = 64 * 1024;

function loggedId(log: string): string | undefined {
  let fd: number;
  try {
    fd = openSync(log, "r");
  } catch {
    return undefined;
  }
  try {
    const head = Buffer.alloc(LOG_HEAD_BYTES);
    const read = readSync(fd, head, 0, head.length, 0);
    const first = head.subarray(0, read).toString("utf8").split("\n", 1)[0];
    const id: unknown = (JSON.parse(first ?? "") as { id?: unknown }).id;
    return typeof id === "string" && id !== "" ? id : undefined;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}
