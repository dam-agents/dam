export const SESSION_ID_VARIABLES = [
  "PLATFORM_SESSION_ID",
  "HARNESS_SESSION_ID",
  "CLAUDE_CODE_SESSION_ID",
  "CODEX_THREAD_ID",
  "PI_SESSION_ID",
  "HERMES_SESSION_ID",
] as const;

export interface CallingSession {
  sessionId: string;
  variable: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the calling Session's id and the variable it came from: the first variable holding one, in the order PLATFORM_SESSION_ENV_VARS lists them (comma-separated), else in the order the harnesses this platform runs set theirs. A blank variable holds none. The id only says which of the Agent's Sessions a command means; nothing decides access by it. */
export function callingSession(
  env: NodeJS.ProcessEnv,
): CallingSession | undefined {
  const listed = (env.PLATFORM_SESSION_ENV_VARS ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const names = listed.length > 0 ? listed : SESSION_ID_VARIABLES;
  for (const variable of names) {
    const sessionId = env[variable]?.trim();
    if (sessionId) return { sessionId, variable };
  }
  return undefined;
}

export const NO_CALLING_SESSION = `run it in a Session whose harness sets ${SESSION_ID_VARIABLES.join(", ")} or the variables PLATFORM_SESSION_ENV_VARS names`;
