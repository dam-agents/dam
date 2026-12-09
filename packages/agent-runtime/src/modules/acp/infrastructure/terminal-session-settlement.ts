import { readFileSync, rmSync } from "node:fs";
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
 * id (runtime-manifest `terminalSessionPins`). A Session of a harness that
 * pins moves to the pinned id, where the harness's ACP side loads it, and its
 * pin goes, so the Session list no longer folds that id back. One of a
 * harness that pins but has no pin never started a conversation, one of a
 * harness whose TUI kept no link to it (`terminalSessionsUnlinked`) cannot be
 * found, and one with no harness was a Shell; none holds anything to load
 * under its id, so they retire.
 * Every other Session stays under its id. All become chats, so a second start
 * finds nothing to move.
 */
export function settleTerminalSessions(deps: {
  store: SessionMetadataStore;
  pinsDirOf: (harness: string) => string | undefined;
  unlinked: (harness: string) => boolean;
  log: (msg: string) => void;
}): void {
  const used: string[] = [];
  const settled = deps.store.settleTerminalSessions(
    (harness, sessionId): TerminalConversation => {
      if (deps.unlinked(harness)) return { kind: "none" };
      const dir = deps.pinsDirOf(harness);
      if (dir === undefined) return { kind: "same-id" };
      const pin = join(dir, sessionId);
      let id = "";
      try {
        id = readFileSync(pin, "utf8").trim();
      } catch {
        return { kind: "none" };
      }
      if (id === "") return { kind: "none" };
      used.push(pin);
      return { kind: "harness-id", id };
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
  deps.log(
    `terminal sessions settled as chats: ${moved.length} moved to the harness's id (${moved.map((m) => `${m.from}→${m.to}`).join(", ")}), ${kept.length} kept, ${retired.length} retired with nothing to load`,
  );
}
