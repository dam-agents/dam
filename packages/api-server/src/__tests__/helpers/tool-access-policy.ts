import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ToolAccessAgent,
  ToolAccessCall,
  ToolAccessGrant,
  ToolAccessQuestion,
} from "../../modules/approvals/domain/tool-access-policy.js";
import { loadWasmToolAccessPolicy } from "../../modules/approvals/infrastructure/wasm-tool-access-policy.js";
import {
  toolAccessGrantOf,
  type GrantedConnection,
  type ToolAccessTemplate,
} from "../../modules/connections/domain/tool-access.js";

const BUILD = fileURLToPath(
  new URL("../../../.mise/tasks/build/policy", import.meta.url),
);

function compiled() {
  const dir = mkdtempSync(join(tmpdir(), "tool-access-policy-"));
  try {
    const wasm = join(dir, "tool_access.wasm");
    execFileSync(BUILD, { env: { ...process.env, usage_wasm: wasm } });
    return readFileSync(wasm);
  } finally {
    rmSync(dir, { recursive: true });
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: the api-server's tool-access policy as it ships: compiled from this tree's Rego by the package's own build task, once for each test worker, and run in the test's own thread. The server runs the same module in threads of its own, which answer as this does. */
export const toolAccessPolicyWasm = compiled();

export const toolAccessPolicy =
  await loadWasmToolAccessPolicy(toolAccessPolicyWasm);

export const agentHolding = (
  granted: readonly GrantedConnection[],
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
): ToolAccessAgent => ({
  restricted: false,
  grants: granted.map((grant) =>
    toolAccessGrantOf(grant, templateOf(grant.connection.templateId)),
  ),
});

export const callOf = (
  tool: string,
  args: Record<string, unknown> = {},
): ToolAccessCall => ({ tool, arguments: args });

// UNIT_BOUNDARY_DESCRIPTION: the question the gate asks about a TLS POST to `host` that names no Connection: one call alone, several as a batch, and without `calls` the first question, which carries no body.
export function questionOf(
  host: string,
  grants: readonly ToolAccessGrant[],
  calls?: readonly ToolAccessCall[],
  { restricted = false } = {},
): ToolAccessQuestion {
  return {
    agent: { restricted, grants },
    request: {
      host,
      tlsHost: host,
      tls: true,
      method: "POST",
      connection: null,
      body: calls && {
        kind: "mcp",
        batch: calls.length > 1,
        calls,
        methods: ["tools/call"],
      },
    },
  };
}
