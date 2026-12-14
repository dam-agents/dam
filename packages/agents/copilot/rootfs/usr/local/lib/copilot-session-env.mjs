/**
 * UNIT_BOUNDARY_DESCRIPTION: Copilot's managed preToolUse hook. Copilot sets
 * no session id on the commands its shell tool runs, so for that tool alone
 * the hook prefixes the command with an export of PLATFORM_SESSION_ID, the id
 * of the session the call runs in, which is the platform session's id. A
 * subagent's call names its own session, not the platform's, so it passes
 * unchanged, as does every other tool. Copilot denies a call whose hook
 * crashes, times out or fails, so the hook never fails: input it cannot read
 * passes unchanged, and it always exits 0. The id only tells the platform
 * where a command's work lands; nothing uses it to decide access.
 */
import { readFileSync } from "node:fs";

const SHELL_TOOL = "bash";
const SESSION_ENV_VAR = "PLATFORM_SESSION_ID";
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function answer(input) {
  if (!isObject(input) || input.toolName !== SHELL_TOOL) return {};
  if (typeof input.agentId === "string" && input.agentId !== "") return {};
  const id = input.sessionId;
  if (typeof id !== "string" || !SAFE_ID.test(id)) return {};
  const args =
    typeof input.toolArgs === "string" ? JSON.parse(input.toolArgs) : input.toolArgs;
  if (!isObject(args) || typeof args.command !== "string") return {};
  return {
    modifiedArgs: {
      ...args,
      command: `export ${SESSION_ENV_VAR}=${id}; ${args.command}`,
    },
  };
}

let out = "{}";
try {
  out = JSON.stringify(answer(JSON.parse(readFileSync(0, "utf8"))));
} catch {}
process.stdout.write(`${out}\n`);
