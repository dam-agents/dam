import type { AgentPermission } from "./modules/agents/permissions.js";
import type { AccessAction, AccessArea } from "./modules/api-keys/access.js";

/* UNIT_BOUNDARY_DESCRIPTION: What a procedure declares about who may call it, read by the gate that enforces it and by the record of every procedure's gate. `access` needs an area and an action of the caller's access entries: with `everyAgent` an entry that reaches every Agent of the owner, so the call is owner-wide; without it any entry, and the call runs across the Agents that entry reaches. `person` needs a person signed in, so no API key. `owner` is an act in the owner's own name, such as accepting the Terms: a sign-in or a person's key, never an Agent's key. `operator` needs the platform operator role. `anyone` is not about Agents and asks nothing. */
export type ProcedureGate =
  | {
      who: "access";
      area: AccessArea;
      action: AccessAction;
      everyAgent: boolean;
    }
  | { who: "person" }
  | { who: "owner" }
  | { who: "operator" }
  | { who: "anyone" };

/* UNIT_BOUNDARY_DESCRIPTION: A procedure's gate and, when the procedure acts on one Agent, the Agent Permission an Agent Editor needs for it. A procedure with `onAgent` names the Agent in its input, and one shared check decides, before it runs, whether the caller reaches that Agent. A permission of null means no editor makes the call as the owner: an editor is answered as any other caller. */
export interface ProcedureRule {
  gate: ProcedureGate;
  onAgent?: { permission: AgentPermission | null };
}

export interface ProcedureMeta {
  rule?: ProcedureRule;
}

export function gateLabel(gate: ProcedureGate): string {
  switch (gate.who) {
    case "access":
      return `${gate.area}: ${gate.action}${gate.everyAgent ? ", every agent" : ""}`;
    case "person":
      return "a signed-in person";
    case "owner":
      return "the owner, not an agent's key";
    case "operator":
      return "a platform operator";
    case "anyone":
      return "anyone";
  }
}

export function ruleLabel(rule: ProcedureRule): string {
  const gate = gateLabel(rule.gate);
  if (!rule.onAgent) return gate;
  const { permission } = rule.onAgent;
  return `${gate}; on one agent${permission === null ? "" : `, editors with ${permission}`}`;
}
