import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dropOwnImport } from "./bob-preload-lib.mjs";

const BOB_VERSION = "2.1.0";
const UPSTREAM_GAP =
  "Bob starts the MCP servers of mcp.json in the background in `bob acp` too, as `bob chat` does, " +
  "neither a cancelled loop nor an empty summary of its automatic context compaction replaces the history, " +
  "and its commands carry the id of the session they run in";
const SESSION_KEY = "bob-acp-patch.session";
const SESSION_HOOK = `globalThis[Symbol.for(${JSON.stringify(SESSION_KEY)})]`;
const SESSION_ENV_VAR = "PLATFORM_SESSION_ID";
const MAX_DEPTH = 32;

/**
 * UNIT_BOUNDARY_DESCRIPTION: `bob acp` builds every session's harness as a
 * non-interactive one, and Bob ties the MCP startup mode to that flag: a
 * session/new, session/load or session/resume answers only after every
 * server of ~/.bob/settings/mcp.json finished its first connect. A stdio
 * server that never answers initialize holds each of them for the MCP SDK's
 * 60 s request timeout, so one broken entry stalls every chat on the agent,
 * and a reopen that also spawns Bob runs out of its load budget. The edit makes the chat
 * process start those servers in the background, as `bob chat` does. The
 * servers a session carries, the platform entry among them, are registered
 * after that startup and are still awaited, so the platform tools are there
 * on the first turn. Bob also compacts its context right after a batch of
 * tool calls, which is where the platform cancels a turn to steer it, and Bob
 * still starts that compaction in a loop already cancelled and replaces the
 * whole history with an empty summary. The second edit starts no compaction
 * in a loop already cancelled; the third keeps the history when the
 * compaction produced no summary. Bob sets no session id on the commands
 * its execute_command starts, and its hooks cannot set one, so the last two
 * edits give each of them, in the foreground and the background,
 * PLATFORM_SESSION_ID: the id of the root task of the task that runs it. The
 * root task's id is the ACP session's, and a subagent or subtask is a task of
 * its own under it, so its commands carry the session's id too. Bob keeps a
 * task's parent in one field, so the edit records each parent as it is set,
 * and a command whose task it cannot place gets no id rather than another's.
 * The preload takes its own --import out of NODE_OPTIONS once Bob's bundle
 * loads, so the processes Bob starts do not inherit it.
 */
const edits = [
  {
    find: 'startupMode:l?"startInBackground":"blockUntilReady"',
    replace: 'startupMode:"startInBackground"',
    count: 1,
  },
  {
    find: "if(l&&t_t(f.getSpend().contextTokens,l,o))",
    replace: "if(l&&!n.cancelled()&&t_t(f.getSpend().contextTokens,l,o))",
    count: 1,
  },
  {
    find: "if(t.cancelled())return;e.replaceMessagesWithSummary(F,{autoTriggered:u})",
    replace: "if(t.cancelled()||!F?.trim())return;e.replaceMessagesWithSummary(F,{autoTriggered:u})",
    count: 1,
  },
  {
    find: 'taskType="normal";parentTaskId;messages=[];',
    replace:
      'taskType="normal";get parentTaskId(){return this.platformParentTaskId}' +
      `set parentTaskId(t){this.platformParentTaskId=t,${SESSION_HOOK}.parent(this.id,t)}` +
      "messages=[];",
    count: 1,
  },
  {
    find: "env:{...process.env}",
    replace: `env:{...process.env,...${SESSION_HOOK}.env(t.env)}`,
    count: 4,
  },
];

const parents = new Map();
const rootOf = (id) => {
  let task = id;
  for (let depth = 0; parents.has(task); depth++) {
    if (depth === MAX_DEPTH) return undefined;
    task = parents.get(task);
  }
  return task;
};
globalThis[Symbol.for(SESSION_KEY)] = {
  parent(id, parentId) {
    if (typeof id !== "string") return;
    if (typeof parentId === "string" && parentId !== "" && parentId !== id)
      parents.set(id, parentId);
    else parents.delete(id);
  },
  env(taskEnv) {
    const id = taskEnv?.id;
    return {
      [SESSION_ENV_VAR]:
        typeof id === "string" && id !== "" ? rootOf(id) : undefined,
    };
  },
};

function patched(url, loaded) {
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", url), "utf8"),
  );
  if (version !== BOB_VERSION)
    return `Bob ${version} is not the ${BOB_VERSION} it targets`;
  let source = Buffer.from(loaded.source).toString("utf8");
  for (const { find, replace, count } of edits) {
    const parts = source.split(find);
    if (parts.length - 1 !== count)
      return `Bob ${version} has ${parts.length - 1} of the ${count} expected matches for an edit`;
    source = parts.join(replace);
  }
  return { ...loaded, source };
}

registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!/\/dist\/bob(\.js)?$/.test(url)) return loaded;
    dropOwnImport("bob-acp-patch.mjs");
    let result;
    try {
      result = patched(url, loaded);
    } catch (error) {
      result = String(error);
    }
    if (typeof result === "object") return result;
    process.stderr.write(
      `bob-acp-patch: not applied: ${result}; drop the patch once ${UPSTREAM_GAP}\n`,
    );
    return loaded;
  },
});
