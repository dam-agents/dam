import { DAM_TOKEN_ENV_VAR } from "../auth/infrastructure/auth-env-reader.js";

export interface AuthRejectionOptions {
  moved?: boolean;
  serverOverride?: boolean;
}

function movedAdvice(serverOverride: boolean): string {
  if (process.env[DAM_TOKEN_ENV_VAR])
    return "point the CLI at the new server and set `DAM_TOKEN` to a token for it";
  return serverOverride
    ? "repeat `--server` with that address to sign in there"
    : "run `dam auth login` to sign in there";
}

export function authRejectionLines(
  reason: string,
  options: AuthRejectionOptions = {},
): string {
  const line = `not authenticated: ${reason}`;
  if (options.moved === true)
    return `${line}; ${movedAdvice(options.serverOverride === true)}`;
  const hint = process.env[DAM_TOKEN_ENV_VAR]
    ? "DAM_TOKEN was rejected — check it is valid and unexpired"
    : "run `dam auth login` first";
  return `${line}\nhint: ${hint}`;
}

export function formatAuthRejection(
  reason: string,
  options: AuthRejectionOptions = {},
): string {
  return `error: ${authRejectionLines(reason, options)}\n`;
}
