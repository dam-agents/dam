import { DAM_TOKEN_ENV_VAR } from "../auth/infrastructure/auth-env-reader.js";

export function formatAuthRejection(reason: string): string {
  const line = `error: not authenticated: ${reason}\n`;
  if (process.env[DAM_TOKEN_ENV_VAR])
    return `${line}hint: DAM_TOKEN was rejected — check it is valid and unexpired\n`;
  if (reason.includes("dam auth login")) return line;
  return `${line}hint: run \`dam auth login\` first\n`;
}
