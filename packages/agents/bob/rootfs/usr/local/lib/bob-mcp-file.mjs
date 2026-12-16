/** UNIT_BOUNDARY_DESCRIPTION: Bob keeps one MCP server per name and lets an
 * entry of its own settings file outrank the one a session/new, session/load
 * or session/resume carries. The mcp-entry driver writes the platform entry
 * into $HOME/.bob/settings/mcp.json for the terminal's `bob chat`, so in
 * `bob acp` that file entry would shadow the session's own copy, the one that
 * carries the session ref, and every platform tool call would name no
 * session. The same holds for every Connection's entry the driver writes,
 * which a session also carries, with its session token when the gateway reads
 * its requests, so the gateway can decide its tool calls for the people of
 * that session. Loaded into `bob acp` alone,
 * this preload drops the platform entry, and every entry the driver last
 * wrote (its state file names them), from what Bob reads out of that one
 * file and puts them back into what Bob writes to it, so the file stays
 * whole for `bob chat` and the driver, and Bob's watch on the file is left
 * alone. A Connection's entry the driver writes while a session runs reaches
 * that session on its next session/load or session/resume. It says so once on stderr when it
 * reads the file and cannot hide the entry, since the symptom would otherwise
 * be only the anonymous calls it exists to prevent, and it leaves
 * NODE_OPTIONS alone until the process reads the file, so a parent that only
 * starts the real Bob still hands the preload down. Bob 2.1.0 reads and
 * writes the file through node:fs by that path; check:harness-patch-pins ties
 * BOB_VERSION to the image pin so a bump runs test:bob-session-ref again. */
import { join } from "node:path";
import { dropOwnImport, interceptFile, pathOf } from "./bob-preload-lib.mjs";

const BOB_VERSION = "2.1.0";
const PLATFORM_ENTRY = "platform-outbound";
const target = join(process.env.HOME ?? "", ".bob", "settings", "mcp.json");
/* UNIT_BOUNDARY_DESCRIPTION: the names the runtime's mcp-entry driver wrote
 * last, from its state file: every one of them also reaches a chat session
 * through its session/new, with the session ref. */
const driverState = join(
  process.env.HOME ?? "",
  ".platform",
  "plugins",
  "mcp-entry",
  "mcp-entry-state.json",
);
const hiddenNames = (original) => {
  const names = new Set([PLATFORM_ENTRY]);
  try {
    const state = JSON.parse(original.readFileSync(driverState, "utf8"));
    for (const name of Array.isArray(state?.installed) ? state.installed : [])
      if (typeof name === "string") names.add(name);
  } catch {}
  return names;
};
const isTarget = (p) => pathOf(p) === target;

const said = new Set();
const sayOnce = (what) => {
  if (said.has(what)) return;
  said.add(what);
  process.stderr.write(`bob-mcp-file: ${what}\n`);
};
const touched = () => dropOwnImport("bob-mcp-file.mjs");

const servers = (text) => {
  const doc = JSON.parse(text);
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return null;
  const list = doc.mcpServers;
  if (typeof list !== "object" || list === null || Array.isArray(list)) return null;
  return { doc, list };
};

const withoutPlatformEntry = (text, original) => {
  try {
    const parsed = servers(text);
    if (!parsed) {
      sayOnce(`${target} holds no mcpServers object, so nothing is hidden`);
      return;
    }
    if (!(PLATFORM_ENTRY in parsed.list)) {
      sayOnce(`${target} holds no ${PLATFORM_ENTRY} entry to hide`);
      return;
    }
    for (const name of hiddenNames(original)) delete parsed.list[name];
    return JSON.stringify(parsed.doc, null, 2);
  } catch (error) {
    sayOnce(
      `cannot parse ${target}, so its ${PLATFORM_ENTRY} entry is not hidden: ${error.message}`,
    );
  }
};

const withPlatformEntry = (text, original) => {
  try {
    const parsed = servers(text);
    if (!parsed || PLATFORM_ENTRY in parsed.list) return;
    const onDisk = servers(original.readFileSync(target, "utf8"));
    if (onDisk?.list[PLATFORM_ENTRY] === undefined) return;
    for (const name of hiddenNames(original))
      if (!(name in parsed.list) && onDisk.list[name] !== undefined)
        parsed.list[name] = onDisk.list[name];
    return JSON.stringify(parsed.doc, null, 2);
  } catch {}
};

interceptFile({
  isRead: isTarget,
  onRead: withoutPlatformEntry,
  onWrite: withPlatformEntry,
  onTouch: touched,
});

export { BOB_VERSION };
