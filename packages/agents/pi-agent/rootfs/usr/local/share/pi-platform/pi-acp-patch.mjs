import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const PATCHED_VERSION = "0.0.35";
const UPSTREAM_GAPS =
  "pi-acp keeps concurrent sessions apart (https://github.com/svkozak/pi-acp/issues/152), " +
  "replays a loaded session without its thinking or its tool calls' arguments " +
  "(https://github.com/svkozak/pi-acp/pull/144 covers the arguments alone), " +
  "can turn off its update notice (https://github.com/svkozak/pi-acp/issues/72), " +
  "reports a reply cut at the output limit as max_tokens, " +
  "fails a turn whose model request failed (https://github.com/svkozak/pi-acp/issues/135), " +
  "writes no retry notice into the reply, " +
  "hands each pi the session ref and token its session/new or session/load carries " +
  "and serves _session/steering, answering promptRequired for a steer that reaches pi after its run settled " +
  "(https://github.com/svkozak/pi-acp/pull/115 does not), " +
  "and restarts pi on a session pi never wrote to its file under the session's own id";
const HELPERS = `globalThis[Symbol.for("platform.pi-acp-patch")]`;
const SESSION_REF_HEADER = "x-platform-session-ref";
const SESSION_TOKEN_HEADER = "x-platform-session-token";
const STEER_METHOD = "_session/steering";
const INJECTED = { outcome: "injected" };
const NO_RUNNING_TURN = { outcome: "promptRequired", reason: "noRunningTurn" };
const endings = new WeakMap();
const settledRuns = new WeakSet();
const sessionRefs = new Map();
const sessionTokens = new Map();
const lastRepliesOfTurns = new WeakMap();
const callArgumentsOfTurns = new WeakMap();

function dropOwnImport() {
  const rest = (process.env.NODE_OPTIONS ?? "")
    .replace(/--import=\S*pi-acp-patch\.mjs/, "")
    .trim();
  if (rest) process.env.NODE_OPTIONS = rest;
  else delete process.env.NODE_OPTIONS;
}

function exited(proc) {
  return proc.child.exitCode !== null || proc.child.signalCode !== null;
}

function settleTurnsOnExit(session) {
  session.proc.child.once("exit", (code, signal) => {
    const turns = [
      ...(session.pendingTurn ? [session.pendingTurn] : []),
      ...session.turnQueue.splice(0),
    ];
    session.pendingTurn = null;
    session.inAgentLoop = false;
    if (turns.length === 0) return;
    const cancelled = session.cancelRequested;
    const error = new Error(
      `pi exited before the turn finished (code=${code}, signal=${signal})`,
    );
    void session.flushEmits().finally(() => {
      for (const turn of turns) {
        if (cancelled) turn.resolve("cancelled");
        else turn.reject(error);
      }
    });
  });
}

function trackRun(session) {
  session.proc.onEvent((ev) => {
    if (ev?.type === "agent_settled") settledRuns.add(session);
  });
}

function runStarted(session) {
  settledRuns.delete(session);
}

function userText(message) {
  const content = message?.content;
  if (typeof content === "string") return content;
  return Array.isArray(content)
    ? content
        .filter((block) => block?.type === "text")
        .map((block) => block.text)
        .join("")
    : "";
}

function steerIntoRun(session, message) {
  return new Promise((resolve) => {
    let queued = message;
    let rpcAnswered = false;
    let taken = false;
    let settled = false;
    let done = false;
    const finish = (answer) => {
      if (done) return;
      done = true;
      stopEvents();
      session.proc.child.off("exit", onExit);
      resolve(answer);
    };
    const withdraw = () => {
      session.proc
        .request({ type: "clear_queue" })
        .catch(() => undefined)
        .finally(() => finish(NO_RUNNING_TURN));
    };
    const onExit = () => finish(NO_RUNNING_TURN);
    const stopEvents = session.proc.onEvent((ev) => {
      if (
        ev?.type === "queue_update" &&
        !rpcAnswered &&
        Array.isArray(ev.steering) &&
        ev.steering.length > 0
      ) {
        queued = ev.steering[ev.steering.length - 1];
      } else if (
        ev?.type === "message_start" &&
        ev.message?.role === "user" &&
        userText(ev.message) === queued
      ) {
        taken = true;
        if (rpcAnswered) finish(INJECTED);
      } else if (ev?.type === "agent_settled") {
        settled = true;
        if (rpcAnswered && !taken) withdraw();
      }
    });
    if (exited(session.proc)) {
      finish(NO_RUNNING_TURN);
      return;
    }
    session.proc.child.once("exit", onExit);
    session.proc.request({ type: "steer", message, images: [] }).then(
      (res) => {
        rpcAnswered = true;
        if (taken || res?.data?.disposition === "handled") finish(INJECTED);
        else if (!res?.success) finish(NO_RUNNING_TURN);
        else if (settled) withdraw();
      },
      () => {
        rpcAnswered = true;
        finish(taken ? INJECTED : NO_RUNNING_TURN);
      },
    );
  });
}

async function extMethod(agent, method, params, bundle) {
  if (method !== STEER_METHOD) throw bundle.RequestError.methodNotFound(method);
  const session = agent.sessions.maybeGet(params?.sessionId);
  if (!session?.pendingTurn || settledRuns.has(session)) return NO_RUNNING_TURN;
  const { message, images } = bundle.promptToPiMessage(
    Array.isArray(params?.prompt) ? params.prompt : [],
  );
  if (images.length > 0) return { outcome: "promptRequired" };
  return steerIntoRun(session, message);
}

function cutAtOutputLimit(piStopReason) {
  return piStopReason === "length";
}

function recordEnding(session, message) {
  endings.set(session, {
    stopReason: message?.stopReason,
    errorMessage: message?.errorMessage,
  });
}

function turnStopReason(session) {
  return cutAtOutputLimit(endings.get(session)?.stopReason)
    ? "max_tokens"
    : "end_turn";
}

function modelRequestError(session) {
  const ending = endings.get(session);
  if (ending?.stopReason !== "error") return undefined;
  return new Error(
    ending.errorMessage
      ? `Model request failed: ${ending.errorMessage}`
      : "Model request failed.",
  );
}

function endTurn(session) {
  if (session.cancelRequested) return session.pendingTurn?.resolve("cancelled");
  const error = modelRequestError(session);
  if (error) session.pendingTurn?.reject(error);
  else session.pendingTurn?.resolve(turnStopReason(session));
}

function lastRepliesOf(messages) {
  let replies = lastRepliesOfTurns.get(messages);
  if (replies) return replies;
  replies = new Set();
  let last;
  for (const message of messages) {
    if (message?.role === "user") {
      if (last) replies.add(last);
      last = undefined;
    } else if (message?.role === "assistant") {
      last = message;
    }
  }
  if (last) replies.add(last);
  lastRepliesOfTurns.set(messages, replies);
  return replies;
}

function cutReply(message, messages) {
  return (
    cutAtOutputLimit(message?.stopReason) && lastRepliesOf(messages).has(message)
  );
}

function replayMeta(message, messages) {
  return cutReply(message, messages)
    ? { _meta: { platform: { stopReason: "max_tokens" } } }
    : {};
}

function callArguments(message, messages) {
  let argumentsByCall = callArgumentsOfTurns.get(messages);
  if (!argumentsByCall) {
    argumentsByCall = new Map();
    for (const m of messages) {
      if (m?.role !== "assistant" || !Array.isArray(m.content)) continue;
      for (const block of m.content) {
        if (block?.type === "toolCall" && block.id)
          argumentsByCall.set(block.id, block.arguments);
      }
    }
    callArgumentsOfTurns.set(messages, argumentsByCall);
  }
  return argumentsByCall.get(message?.toolCallId);
}

function fileTitle(toolName, args, cwd) {
  if (toolName !== "write" && toolName !== "edit") return undefined;
  const path = args?.path;
  if (typeof path !== "string" || !path) return undefined;
  const dir = cwd && !cwd.endsWith("/") ? `${cwd}/` : cwd;
  return dir && path.startsWith(dir) ? path.slice(dir.length) : path;
}

async function replayThinking(agent, sessionId, message) {
  if (!Array.isArray(message?.content)) return;
  for (const block of message.content) {
    if (block?.type !== "thinking" || typeof block.thinking !== "string")
      continue;
    if (!block.thinking.trim() || block.redacted) continue;
    await agent.conn.sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: block.thinking },
      },
    });
  }
}

function sessionHeaderOf(mcpServers, name) {
  for (const server of Array.isArray(mcpServers) ? mcpServers : []) {
    const header = (Array.isArray(server?.headers) ? server.headers : []).find(
      (h) => String(h?.name).toLowerCase() === name,
    );
    if (typeof header?.value === "string" && header.value) return header.value;
  }
  return undefined;
}

function rememberSessionRef(sessionId, mcpServers) {
  const ref = sessionHeaderOf(mcpServers, SESSION_REF_HEADER);
  if (ref) sessionRefs.set(sessionId, ref);
  const token = sessionHeaderOf(mcpServers, SESSION_TOKEN_HEADER);
  if (token) sessionTokens.set(sessionId, token);
}

function sessionArgs(sessionPath, sessionId) {
  return sessionId !== undefined && !existsSync(sessionPath)
    ? ["--session-id", sessionId]
    : ["--session", sessionPath];
}

function piEnv(sessionId, mcpServers) {
  const known = (header, remembered) =>
    sessionHeaderOf(mcpServers, header) ??
    (sessionId === undefined ? undefined : remembered.get(sessionId));
  const ref = known(SESSION_REF_HEADER, sessionRefs);
  const token = known(SESSION_TOKEN_HEADER, sessionTokens);
  if (!ref && !token) return process.env;
  return {
    ...process.env,
    ...(ref && { PLATFORM_SESSION_REF: ref }),
    ...(token && { PLATFORM_SESSION_TOKEN: token }),
  };
}

const edits = [
  {
    find: "    this.sessions.closeAllExcept?.(session.sessionId);\n",
    replace: "",
    count: 2,
  },
  {
    find: "          list: {},\n          delete: {}\n",
    replace: "          list: {},\n          delete: {},\n          close: {}\n",
    count: 1,
  },
  {
    find: "  async cancel(params) {\n",
    replace:
      "  async closeSession(params) {\n" +
      "    this.sessions.close(params.sessionId);\n" +
      "    return {};\n" +
      "  }\n" +
      "  async cancel(params) {\n",
    count: 1,
  },
  {
    find: "    this.proc.onEvent((ev) => this.handlePiEvent(ev));\n",
    replace:
      "    this.proc.onEvent((ev) => this.handlePiEvent(ev));\n" +
      `    ${HELPERS}.settleTurnsOnExit(this);\n` +
      `    ${HELPERS}.trackRun(this);\n`,
    count: 1,
  },
  {
    find: "  maybeGet(sessionId) {\n    return this.sessions.get(sessionId);\n  }\n",
    replace:
      "  maybeGet(sessionId) {\n" +
      "    const s = this.sessions.get(sessionId);\n" +
      `    if (s && ${HELPERS}.exited(s.proc)) this.sessions.delete(sessionId);\n` +
      "    return this.sessions.get(sessionId);\n" +
      "  }\n",
    count: 1,
  },
  {
    find: "    const updateNotice = buildUpdateNotice();\n",
    replace: "    const updateNotice = null;\n",
    count: 1,
  },
  {
    find: '      case "turn_end": {\n        break;\n      }\n',
    replace:
      '      case "turn_end": {\n' +
      `        ${HELPERS}.recordEnding(this, ev.message);\n` +
      "        break;\n" +
      "      }\n",
    count: 1,
  },
  {
    find: "  startTurn(t) {\n    this.cancelRequested = false;\n",
    replace:
      "  startTurn(t) {\n" +
      "    this.cancelRequested = false;\n" +
      `    ${HELPERS}.recordEnding(this, undefined);\n` +
      `    ${HELPERS}.runStarted(this);\n`,
    count: 1,
  },
  {
    find:
      '    const reason = this.cancelRequested ? "cancelled" : "end_turn";\n' +
      "    this.pendingTurn?.resolve(reason);\n",
    replace: `    ${HELPERS}.endTurn(this);\n`,
    count: 1,
  },
  {
    find:
      '      case "auto_retry_start": {\n' +
      "        this.emit({\n" +
      '          sessionUpdate: "agent_message_chunk",\n' +
      '          content: { type: "text", text: formatAutoRetryMessage(ev) }\n' +
      "        });\n" +
      "        break;\n" +
      "      }\n" +
      '      case "auto_retry_end": {\n' +
      "        this.emit({\n" +
      '          sessionUpdate: "agent_message_chunk",\n' +
      '          content: { type: "text", text: "Retry finished, resuming." }\n' +
      "        });\n" +
      "        break;\n" +
      "      }\n",
    replace: "",
    count: 1,
  },
  {
    find: '      if (role === "assistant") {\n',
    replace:
      '      if (role === "assistant") {\n' +
      `        await ${HELPERS}.replayThinking(this, session.sessionId, m);\n`,
    count: 1,
  },
  {
    find: "              title: bashCommand(m) ?? toolName,\n",
    replace: `              title: bashCommand(m) ?? bashCommand(${HELPERS}.callArguments(m, messages)) ?? toolName,\n`,
    count: 1,
  },
  {
    find:
      "            title: toolName,\n" +
      '            kind: toolName === "read" ? "read" : toolName === "write" || toolName === "edit" ? "edit" : "other",\n',
    replace:
      `            title: ${HELPERS}.fileTitle(toolName, ${HELPERS}.callArguments(m, messages), params.cwd) ?? toolName,\n` +
      '            kind: toolName === "read" ? "read" : toolName === "write" || toolName === "edit" ? "edit" : "other",\n',
    count: 1,
  },
  {
    find:
      "                title: toolName,\n" +
      "                kind: toToolKind(toolName),\n" +
      "                status,\n",
    replace:
      `                title: ${HELPERS}.fileTitle(toolName, rawInput, this.cwd) ?? toolName,\n` +
      "                kind: toToolKind(toolName),\n" +
      "                status,\n",
    count: 1,
  },
  {
    find:
      '                sessionUpdate: "tool_call_update",\n' +
      "                toolCallId,\n" +
      "                status,\n" +
      "                locations,\n" +
      "                rawInput\n",
    replace:
      '                sessionUpdate: "tool_call_update",\n' +
      "                toolCallId,\n" +
      `                title: ${HELPERS}.fileTitle(toolName, rawInput, this.cwd),\n` +
      "                status,\n" +
      "                locations,\n" +
      "                rawInput\n",
    count: 1,
  },
  {
    find:
      "            title: toolName,\n" +
      "            kind: toToolKind(toolName),\n" +
      '            status: "in_progress",\n',
    replace:
      `            title: ${HELPERS}.fileTitle(toolName, args, this.cwd) ?? toolName,\n` +
      "            kind: toToolKind(toolName),\n" +
      '            status: "in_progress",\n',
    count: 1,
  },
  {
    find:
      '            sessionUpdate: "tool_call_update",\n' +
      "            toolCallId,\n" +
      '            status: "in_progress",\n' +
      "            locations,\n" +
      "            rawInput: args\n",
    replace:
      '            sessionUpdate: "tool_call_update",\n' +
      "            toolCallId,\n" +
      `            title: ${HELPERS}.fileTitle(toolName, args, this.cwd),\n` +
      '            status: "in_progress",\n' +
      "            locations,\n" +
      "            rawInput: args\n",
    count: 1,
  },
  {
    find:
      "        const text = normalizePiAssistantText(m?.content);\n" +
      "        if (text) {\n" +
      "          await this.conn.sessionUpdate({\n" +
      "            sessionId: session.sessionId,\n",
    replace:
      "        const text = normalizePiAssistantText(m?.content);\n" +
      `        if (text || ${HELPERS}.cutReply(m, messages)) {\n` +
      "          await this.conn.sessionUpdate({\n" +
      "            sessionId: session.sessionId,\n" +
      `            ...${HELPERS}.replayMeta(m, messages),\n`,
    count: 1,
  },
  {
    find: '      stdio: "pipe",\n      env: process.env\n',
    replace: '      stdio: "pipe",\n      env: params.env ?? process.env\n',
    count: 1,
  },
  {
    find: "        cwd: params.cwd,\n        piCommand: params.piCommand\n      });\n",
    replace:
      "        cwd: params.cwd,\n" +
      "        piCommand: params.piCommand,\n" +
      `        env: ${HELPERS}.piEnv(undefined, params.mcpServers)\n` +
      "      });\n",
    count: 1,
  },
  {
    find: '    if (params.sessionPath) args.push("--session", params.sessionPath);\n',
    replace: `    if (params.sessionPath) args.push(...${HELPERS}.sessionArgs(params.sessionPath, params.sessionId));\n`,
    count: 1,
  },
  {
    find:
      "          sessionPath: stored.sessionFile,\n" +
      "          piCommand: process.env.PI_ACP_PI_COMMAND\n",
    replace:
      "          sessionPath: stored.sessionFile,\n" +
      "          sessionId,\n" +
      "          piCommand: process.env.PI_ACP_PI_COMMAND,\n" +
      `          env: ${HELPERS}.piEnv(sessionId, opts?.mcpServers)\n`,
    count: 1,
  },
  {
    find: "  async initialize(params) {\n",
    replace:
      "  async extMethod(method, params) {\n" +
      `    return ${HELPERS}.extMethod(this, method, params, { RequestError, promptToPiMessage });\n` +
      "  }\n" +
      "  async initialize(params) {\n",
    count: 1,
  },
  {
    find:
      "    return {\n" +
      "      protocolVersion: requested === supportedVersion ? requested : supportedVersion,\n",
    replace:
      "    return {\n" +
      "      _meta: { steering: { supported: true } },\n" +
      "      protocolVersion: requested === supportedVersion ? requested : supportedVersion,\n",
    count: 1,
  },
  {
    find: "    this.mcpServers = opts.mcpServers;\n",
    replace:
      "    this.mcpServers = opts.mcpServers;\n" +
      `    ${HELPERS}.rememberSessionRef(opts.sessionId, opts.mcpServers);\n`,
    count: 1,
  },
];

function patched(url, loaded) {
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", url), "utf8"),
  );
  if (version !== PATCHED_VERSION)
    return `pi-acp ${version} is not the ${PATCHED_VERSION} it targets`;
  let source = Buffer.from(loaded.source).toString("utf8");
  for (const { find, replace, count } of edits) {
    const parts = source.split(find);
    if (parts.length - 1 !== count)
      return `pi-acp ${version} has ${parts.length - 1} of the ${count} expected matches for an edit`;
    source = parts.join(replace);
  }
  return { ...loaded, source };
}

dropOwnImport();
globalThis[Symbol.for("platform.pi-acp-patch")] = {
  exited,
  settleTurnsOnExit,
  recordEnding,
  endTurn,
  cutReply,
  replayMeta,
  callArguments,
  fileTitle,
  sessionArgs,
  piEnv,
  rememberSessionRef,
  replayThinking,
  trackRun,
  runStarted,
  extMethod,
};

registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.endsWith("/pi-acp/dist/index.js")) return loaded;
    let result;
    try {
      result = patched(url, loaded);
    } catch (error) {
      result = String(error);
    }
    if (typeof result === "object") return result;
    process.stderr.write(
      `pi-acp-patch: not applied: ${result}; drop the patch once ${UPSTREAM_GAPS}\n`,
    );
    return loaded;
  },
});
