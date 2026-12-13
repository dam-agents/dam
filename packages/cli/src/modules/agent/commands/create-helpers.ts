import { AGENT_ID_RE, ENV_NAME_RE, type EnvVar } from "api-server-api";
import { err, ok, type Result } from "../../../result.js";
import type { AuthRequiredError, TransportError } from "../../shared/errors.js";

export type EnvParseError =
  | { kind: "missing-equals"; input: string }
  | { kind: "invalid-name"; key: string };

export interface ParsedEnv {
  vars: EnvVar[];
  duplicates: readonly string[];
}

export function parseEnvFlag(
  values: readonly string[],
): Result<ParsedEnv, EnvParseError> {
  const map = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const raw of values) {
    const eq = raw.indexOf("=");
    if (eq < 0) return err({ kind: "missing-equals", input: raw });
    const key = raw.slice(0, eq);
    const value = raw.slice(eq + 1);
    if (!ENV_NAME_RE.test(key)) return err({ kind: "invalid-name", key });
    if (map.has(key)) duplicates.add(key);
    map.set(key, value);
  }
  return ok({
    vars: [...map.entries()].map(([name, value]) => ({ name, value })),
    duplicates: [...duplicates],
  });
}

export type NameValidationError = "empty" | "id-shape";

export function validateAgentName(
  name: string,
): Result<void, NameValidationError> {
  if (name.length === 0) return err("empty");
  if (AGENT_ID_RE.test(name)) return err("id-shape");
  return ok(undefined);
}

// UNIT_BOUNDARY_DESCRIPTION: a create the server never answered, or answered only to ask for a sign-in: printed as every other command prints it, "cannot reach server" for the first, so a caller that retries on that line retries a create too. A refusal the server gave keeps the create's own wording.
export function unanswered(error: TransportError | AuthRequiredError): boolean {
  return error.kind === "auth-required" || error.serverCode === undefined;
}

export function errorReason(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  return "unknown failure";
}
