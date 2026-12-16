import type {
  AgentPolicy,
  AgentPolicyRuleInput,
  AgentPolicyService,
} from "api-server-api";
import { securityLog } from "../../../core/security-log.js";
import type { AgentPolicyRepository } from "../infrastructure/agent-policy-repository.js";

export type AgentPolicyForUser = (user: {
  sub: string;
  email: string | null;
}) => AgentPolicyService;

/* UNIT_BOUNDARY_DESCRIPTION: one Agent's policy and the rules split from it, as the Agent's settings and Sentry read them. */
export async function agentPolicyOf(
  repo: AgentPolicyRepository,
  agentId: string,
): Promise<AgentPolicy> {
  const [policy, rules] = await Promise.all([
    repo.read(agentId),
    repo.readRules(agentId),
  ]);
  return {
    agentId,
    text: policy.text,
    version: policy.version,
    updatedAt: policy.updatedAt,
    updatedByEmail: policy.updatedByEmail,
    rulesVersion: rules.version,
    rules: rules.rules.map((rule) => ({
      text: rule.text,
      kind: rule.kind,
      operations: rule.operations.map((o) => ({ ...o })),
      roles: [...rule.roles],
    })),
  };
}

// UNIT_BOUNDARY_DESCRIPTION: a person's read and save of an Agent's policy; the router decides who may call each, so only the Agent's owner saves. A save logs who saved which version of which Agent's policy and how long the text is, never the text; Sentry picks the new version up and splits it, with no Agent or gateway restart.
export function createAgentPolicyForUser(deps: {
  repo: AgentPolicyRepository;
  forConnection: AgentPolicyService["forConnection"];
}): AgentPolicyForUser {
  return (user) => ({
    get: ({ agentId }) => agentPolicyOf(deps.repo, agentId),
    forConnection: deps.forConnection,
    async save({ agentId, text }) {
      const saved = await deps.repo.save(agentId, text, user);
      securityLog("info", "agent_policy.saved", {
        category: "resource",
        actor: user.sub,
        actorKind: "user",
        surface: "ui",
        agentId,
        target: "agent-policy",
        result: "success",
        detail: { version: saved.version, chars: text.length },
      });
      return agentPolicyOf(deps.repo, agentId);
    },
  });
}

// UNIT_BOUNDARY_DESCRIPTION: the rules of an Agent's policy that decide its calls on one of its MCP Connections, as its tool access shows them, read-only, in the company rules' shape. An Agent with Sentry off, or a Connection that is not one of its MCP Connections, gets none. A rule that names no operation covers every call of the Agent; one that names a tool or an operation of it on the Connection's MCP server shows under that tool or operation.
export function createAgentPolicyRulesReader(deps: {
  repo: AgentPolicyRepository;
  sentryOn: (agentId: string) => Promise<boolean>;
  mcpHostOf: (agentId: string, connectionId: string) => Promise<string | null>;
}): AgentPolicyService["forConnection"] {
  return async ({ agentId, connectionId }) => {
    const [stored, on, host] = await Promise.all([
      deps.repo.readRules(agentId),
      deps.sentryOn(agentId),
      deps.mcpHostOf(agentId, connectionId),
    ]);
    if (!on || host === null)
      return { version: stored.version, agentWide: [], tools: [] };
    return {
      version: stored.version,
      agentWide: stored.rules
        .filter((rule) => rule.operations.length === 0)
        .map((rule) => ({
          text: rule.text,
          kind: rule.kind,
          roles: [...rule.roles],
        })),
      tools: stored.rules.flatMap((rule) =>
        rule.operations
          .filter((o) => o.host.toLowerCase() === host.toLowerCase())
          .map((o) => ({
            tool: o.tool,
            operation: o.operation,
            text: rule.text,
            kind: rule.kind,
            roles: [...rule.roles],
          })),
      ),
    };
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: rules Sentry wrote that an Agent's policy cannot take: an operation on a host none of the Agent's MCP Connections serves, or one its tool does not read from a call there. */
export class InvalidAgentPolicyRules extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidAgentPolicyRules";
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: an Agent the install does not hold, for a write of its policy rules. */
export class UnknownPolicyAgent extends Error {
  constructor(readonly agentId: string) {
    super(`no such agent on this install: ${agentId}`);
    this.name = "UnknownPolicyAgent";
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: the MCP Connections an Agent holds, as an agent policy rule's operations are checked against them: each one's MCP host and the operations each of its tools reads from a call. */
export interface PolicyTarget {
  readonly host: string;
  readonly operations: Readonly<Record<string, readonly string[]>>;
}

function unknownOperation(
  rules: readonly AgentPolicyRuleInput[],
  targets: readonly PolicyTarget[],
): string | null {
  for (const rule of rules)
    for (const o of rule.operations) {
      const onHost = targets.filter(
        (target) => target.host.toLowerCase() === o.host.toLowerCase(),
      );
      if (onHost.length === 0)
        return `"${rule.text}" names the host ${o.host}, which no MCP Connection of this agent serves`;
      if (
        o.operation !== null &&
        !onHost.some((target) =>
          (target.operations[o.tool] ?? []).includes(o.operation!),
        )
      )
        return `"${rule.text}" names the operation ${o.operation} of the tool ${o.tool}, which no MCP Connection of this agent on ${o.host} reads`;
    }
  return null;
}

// UNIT_BOUNDARY_DESCRIPTION: Sentry's write of the rules it split from one version of an Agent's policy: it checks each operation against the Agent's MCP Connections, replaces every stored rule of that Agent, tells the tool-access policy's sync so the next decision follows them, and logs the Agent, the version and how many rules, never their words. Throws UnknownPolicyAgent for an Agent the install does not hold, InvalidAgentPolicyRules for an operation the Agent's Connections do not have, and StaleAgentPolicyVersion for a version other than the one the Agent's policy holds.
export function createAgentPolicyRulesWriter(deps: {
  repo: AgentPolicyRepository;
  changed: () => Promise<void> | void;
  targetsOf: (agentId: string) => Promise<readonly PolicyTarget[] | null>;
}): {
  write(
    agentId: string,
    version: number,
    rules: readonly AgentPolicyRuleInput[],
  ): Promise<{ version: number; written: number }>;
} {
  return {
    async write(agentId, version, rules) {
      const targets = await deps.targetsOf(agentId);
      if (targets === null) throw new UnknownPolicyAgent(agentId);
      const unknown = unknownOperation(rules, targets);
      if (unknown !== null) throw new InvalidAgentPolicyRules(unknown);
      const { written } = await deps.repo.replaceRules(agentId, version, rules);
      await deps.changed();
      securityLog("info", "agent_policy.rules_written", {
        category: "resource",
        actor: "sentry",
        actorKind: "system",
        surface: "other",
        agentId,
        target: "agent-policy",
        result: "success",
        detail: { version, rules: written },
      });
      return { version, written };
    },
  };
}
