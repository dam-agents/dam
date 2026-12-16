import type { Connection, ToolMode } from "api-server-api";
import {
  mcpServerOf,
  readToolsOf,
  type ToolAccessTemplate,
} from "./tool-access.js";

export type ToolRuleMode = "allow" | "ask_always" | "ask_once" | "block";

/* UNIT_BOUNDARY_DESCRIPTION: where a tool rule came from: the Agent's description, a person's setting, or the tool access of the release before, copied on upgrade. */
export type ToolRuleOrigin = "description" | "user" | "migrated";

/* UNIT_BOUNDARY_DESCRIPTION: the remembered answer of an ask once rule, as `tool_answers` stores it. */
export interface StoredToolAnswer {
  readonly verdict: "allow" | "deny";
  readonly answeredBy: string;
  readonly answeredAt: Date;
}

/* UNIT_BOUNDARY_DESCRIPTION: one row of `tool_rules` with its id and its scope: the Connection, and the Agent whose grant it belongs to, or null for a row of the Connection's tool mode. `origin`, `reason` and `updatedBy` say where it came from: the description and its words, or the person who set it. `answer` is the rule's remembered answer, or null. */
export interface ScopedToolRule {
  readonly id: string;
  readonly connectionId: string;
  readonly agentId: string | null;
  readonly toolGroup: "read" | "other" | null;
  readonly tool: string | null;
  readonly operation: string | null;
  readonly mode: ToolRuleMode;
  readonly origin: ToolRuleOrigin;
  readonly reason: string | null;
  readonly updatedBy: string;
  readonly answer: StoredToolAnswer | null;
}

/* UNIT_BOUNDARY_DESCRIPTION: every grant of the install, the granted Connections and every tool rule, as one consistent read of the database saw them. Grants are in the order the read gave them. */
export interface ToolAccessSnapshot {
  readonly connections: readonly Connection[];
  readonly grants: readonly {
    readonly agentId: string;
    readonly connectionId: string;
  }[];
  readonly rules: readonly ScopedToolRule[];
}

export interface ToolAccessDataAnswer {
  readonly verdict: "allow" | "deny";
  readonly answered_by: string;
  readonly answered_at: string;
}

export interface ToolAccessDataRule {
  readonly id: string;
  readonly tool_group: "read" | "other" | null;
  readonly tool: string | null;
  readonly operation: string | null;
  readonly mode: ToolRuleMode;
  readonly origin: ToolRuleOrigin;
  readonly reason: string | null;
  readonly updated_by: string;
  readonly answer: ToolAccessDataAnswer | null;
}

export interface ToolAccessDataConnection {
  readonly host: string;
  readonly default_mode: ToolMode | null;
  readonly read_tools: readonly string[];
  readonly rules: readonly ToolAccessDataRule[];
}

export interface ToolAccessDataGrant {
  readonly connection: string;
  readonly rules: readonly ToolAccessDataRule[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the data the tool-access policy decides from, in the shape `helm/policy/tool_access.rego` reads under `data.tool_access`, without its version. The rows of a Connection's tool mode sit on the Connection and the rows of a grant on the grant, so the policy finds them without scanning every rule of the install. */
export interface ToolAccessData {
  readonly connections: Readonly<Record<string, ToolAccessDataConnection>>;
  readonly grants: Readonly<Record<string, readonly ToolAccessDataGrant[]>>;
}

function dataRuleOf(rule: ScopedToolRule): ToolAccessDataRule {
  return {
    id: rule.id,
    tool_group: rule.toolGroup,
    tool: rule.tool,
    operation: rule.operation,
    mode: rule.mode,
    origin: rule.origin,
    reason: rule.reason,
    updated_by: rule.updatedBy,
    answer: rule.answer
      ? {
          verdict: rule.answer.verdict,
          answered_by: rule.answer.answeredBy,
          answered_at: rule.answer.answeredAt.toISOString(),
        }
      : null,
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the policy's data from one read of the database. The tool rules go as they are stored, each with its id, where it came from and its remembered answer, so the policy evaluates them as data and the gate can name the rules an answer is remembered for. What the database does not hold comes with each Connection: its MCP host, its Template's default tool mode, and its read tools (the Template's own read list where it declares one, else the stored tools the server marks as reading). Only a Connection whose requests the gateway reads can limit a tool call, so the others and their rules are left out; every grant goes in, so the policy can tell a Connection the Agent holds from one it does not. */
export function toolAccessDataOf(
  snapshot: ToolAccessSnapshot,
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
): ToolAccessData {
  const modeRules = new Map<string, ToolAccessDataRule[]>();
  const grantRules = new Map<string, ToolAccessDataRule[]>();
  for (const rule of snapshot.rules) {
    const key =
      rule.agentId === null
        ? rule.connectionId
        : `${rule.agentId}\n${rule.connectionId}`;
    const into = rule.agentId === null ? modeRules : grantRules;
    const list = into.get(key) ?? [];
    list.push(dataRuleOf(rule));
    into.set(key, list);
  }
  const connections: Record<string, ToolAccessDataConnection> = {};
  for (const connection of snapshot.connections) {
    const server = mcpServerOf(connection);
    if (!server) continue;
    const template = templateOf(connection.templateId);
    connections[connection.id] = {
      host: server.host,
      default_mode: template?.defaultToolMode ?? null,
      read_tools: readToolsOf(connection, template),
      rules: modeRules.get(connection.id) ?? [],
    };
  }
  const grants: Record<string, ToolAccessDataGrant[]> = {};
  for (const grant of snapshot.grants)
    (grants[grant.agentId] ??= []).push({
      connection: grant.connectionId,
      rules: Object.hasOwn(connections, grant.connectionId)
        ? (grantRules.get(`${grant.agentId}\n${grant.connectionId}`) ?? [])
        : [],
    });
  return { connections, grants };
}
