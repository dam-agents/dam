import { DAM_TOKEN_ENV_VAR } from "../auth/infrastructure/auth-env-reader.js";

export function formatAuthRejection(reason: string, moved = false): string {
  if (moved) {
    const advice = process.env[DAM_TOKEN_ENV_VAR]
      ? "point the CLI at the new server and set `DAM_TOKEN` to a token for it"
      : "run `dam auth login` to sign in there";
    return `error: not authenticated: ${reason}; ${advice}\n`;
  }
  const hint = process.env[DAM_TOKEN_ENV_VAR]
    ? "DAM_TOKEN was rejected — check it is valid and unexpired"
    : "run `dam auth login` first";
  return `error: not authenticated: ${reason}\nhint: ${hint}\n`;
}
