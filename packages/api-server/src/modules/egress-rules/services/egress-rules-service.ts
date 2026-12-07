import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  PLATFORM_ENVIRONMENTS_SOURCE,
  wildcardHostNarrowingError,
  type PlatformRuleState,
  type ChildEgressState,
  type EgressPreset,
  type EgressRuleCreateInput,
  type EgressRuleUpdateInput,
  type EgressRuleView,
  type EgressRulesService,
} from "api-server-api";
import type { EgressRulesRepository } from "../infrastructure/egress-rules-repository.js";
import type { EgressRuleRow } from "../domain/types.js";
import type { AgentL7HostsPort } from "../infrastructure/k8s-agent-l7-hosts-port.js";
import type { PresetSeeder } from "./preset-seeder.js";
import { reconvergeAgentL7Hosts } from "./l7-promotion-reconcile.js";
import { createEgressRuleWriter } from "./egress-rule-writer.js";
import { auditedRulePath } from "../../approvals/domain/audit-path.js";
import { securityLog } from "../../../core/security-log.js";

export interface CreateEgressRulesServiceDeps {
  repo: EgressRulesRepository;
  l7Hosts: AgentL7HostsPort;
  presetSeeder?: PresetSeeder;
  trustedHosts: readonly string[];
  isAgentOwnedBy(agentId: string, ownerSub: string): Promise<boolean>;
  ownerSub: string;
  actor: string;
  resolveUserEmail(sub: string): Promise<string | null>;
  // UNIT_BOUNDARY_DESCRIPTION: what follows the platform's Environments rule: the Agent's key goes when the owner removes the rule and comes back, new, when they restore it. Absent, the rule's state reads unavailable.
  platformAccess?: {
    withdraw(agentId: string): Promise<void>;
    restore(agentId: string, ownerSub: string): Promise<EgressRuleRow | null>;
    state(agentId: string): Promise<PlatformRuleState>;
  };
  // UNIT_BOUNDARY_DESCRIPTION: the owner's toggle that lets the Agent's sub-agents and Environments have network access of their own. Absent, or `available` false (the owner lacks the Environments feature, or the Agent is a child), the toggle reads unavailable and cannot be switched.
  childEgress?: {
    available(agentId: string): Promise<boolean>;
    isGranted(agentId: string): Promise<boolean>;
    set(agentId: string, on: boolean, decidedBy: string): Promise<void>;
  };
}

const WRITTEN_BY_A_PERSON = new Set(["manual", "inbox"]);

function toView(row: EgressRuleRow): EgressRuleView {
  return {
    id: row.id,
    agentId: row.agentId,
    host: row.host,
    ...(row.port ? { port: row.port } : {}),
    method: row.method,
    pathPattern: row.pathPattern,
    verdict: row.verdict,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt.toISOString(),
    source: row.source,
  };
}

export function createEgressRulesService(
  deps: CreateEgressRulesServiceDeps,
): EgressRulesService {
  const writer = createEgressRuleWriter({
    repo: deps.repo,
    l7Hosts: deps.l7Hosts,
  });

  function logNotOwner(agentId: string, detail: Record<string, unknown>) {
    securityLog("warn", "authz.owner_mismatch", {
      category: "authz",
      actor: deps.ownerSub,
      actorKind: "user",
      agentId,
      decision: "deny",
      reason: "not-owner",
      detail,
    });
  }

  return {
    async listForAgent(agentId) {
      if (!(await deps.isAgentOwnedBy(agentId, deps.ownerSub))) return [];
      const rows = await deps.repo.listForAgent(agentId);
      const deciders = [
        ...new Set(
          rows
            .filter((row) => WRITTEN_BY_A_PERSON.has(row.source))
            .map((row) => row.decidedBy),
        ),
      ];
      const emails = new Map(
        await Promise.all(
          deciders.map(
            async (sub) =>
              [
                sub,
                await deps.resolveUserEmail(sub).catch(() => null),
              ] as const,
          ),
        ),
      );
      return rows.map((row) => {
        const email = WRITTEN_BY_A_PERSON.has(row.source)
          ? emails.get(row.decidedBy)
          : null;
        return { ...toView(row), ...(email && { decidedByEmail: email }) };
      });
    },

    async get(id) {
      const rule = await deps.repo.getById(id);
      if (!rule || !(await deps.isAgentOwnedBy(rule.agentId, deps.ownerSub))) {
        if (rule) {
          logNotOwner(rule.agentId, { surface: "egress-rule.get", ruleId: id });
        }
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "egress rule not found",
        });
      }
      return toView(rule);
    },

    async currentPreset(agentId) {
      if (!(await deps.isAgentOwnedBy(agentId, deps.ownerSub))) return "none";
      return deps.repo.getPresetForAgent(agentId);
    },

    async trustedHosts() {
      return deps.trustedHosts;
    },

    async create(input: EgressRuleCreateInput) {
      if (!(await deps.isAgentOwnedBy(input.agentId, deps.ownerSub))) {
        logNotOwner(input.agentId, { surface: "egress-rule.create" });
        throw new TRPCError({ code: "NOT_FOUND", message: "agent not found" });
      }
      const outcome = await writer.insert({
        id: randomUUID(),
        agentId: input.agentId,
        host: input.host,
        ...(input.port ? { port: input.port } : {}),
        method: input.method,
        pathPattern: input.pathPattern,
        verdict: input.verdict,
        decidedBy: deps.actor,
        source: "manual",
      });
      if (outcome.kind === "verdict-clash") {
        throw new TRPCError({
          code: "CONFLICT",
          message: `an equivalent rule already exists with verdict '${outcome.existing.verdict}' — revoke it and create the rule again`,
        });
      }
      const row = outcome.row;
      if ((row.port ?? null) !== (input.port ?? null)) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `an equivalent rule already exists ${row.port ? `for port ${row.port}` : "without a port"} — revoke it and create the rule again`,
        });
      }
      securityLog("info", "egress_rule.create", {
        category: "authz-list",
        actor: deps.ownerSub,
        actorKind: "user",
        agentId: input.agentId,
        target: input.host,
        decision: input.verdict,
        detail: {
          method: input.method,
          ...auditedRulePath(input.pathPattern),
          ruleId: row.id,
          source: "manual",
          ...(input.host === "*" &&
          input.method === "*" &&
          input.pathPattern === "*"
            ? { unrestricted: true }
            : {}),
        },
      });
      return toView(row);
    },

    async update(input: EgressRuleUpdateInput) {
      const rule = await deps.repo.getById(input.id);
      if (!rule || !(await deps.isAgentOwnedBy(rule.agentId, deps.ownerSub))) {
        if (rule) {
          logNotOwner(rule.agentId, {
            surface: "egress-rule.update",
            ruleId: input.id,
          });
        }
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "egress rule not found",
        });
      }
      if (rule.source === PLATFORM_ENVIRONMENTS_SOURCE)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "the platform's Environments rule cannot be edited; remove it, or keep it as it is",
        });
      const method = input.method ?? rule.method;
      const pathPattern = input.pathPattern ?? rule.pathPattern;
      const verdict = input.verdict ?? rule.verdict;
      const narrowing = wildcardHostNarrowingError({
        host: rule.host,
        method,
        pathPattern,
      });
      if (narrowing)
        throw new TRPCError({ code: "BAD_REQUEST", message: narrowing });
      const updated = await deps.repo.updateTakeOwnership({
        id: input.id,
        method,
        pathPattern,
        verdict,
        decidedBy: deps.actor,
        source: "manual",
      });
      if (!updated) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "egress rule not found",
        });
      }
      securityLog("info", "egress_rule.update", {
        category: "authz-list",
        actor: deps.ownerSub,
        actorKind: "user",
        agentId: updated.agentId,
        target: updated.host,
        decision: input.verdict,
        detail: {
          ruleId: input.id,
          method: input.method,
          ...(input.pathPattern === undefined
            ? {}
            : auditedRulePath(input.pathPattern)),
          priorVerdict: rule.verdict,
        },
      });
      await reconvergeAgentL7Hosts(deps, updated.agentId);
      return toView(updated);
    },

    async revoke(id) {
      const rule = await deps.repo.getById(id);
      if (!rule || !(await deps.isAgentOwnedBy(rule.agentId, deps.ownerSub)))
        return;
      await deps.repo.revoke(id);
      if (rule.source === PLATFORM_ENVIRONMENTS_SOURCE)
        await deps.platformAccess?.withdraw(rule.agentId);
      securityLog("info", "egress_rule.revoke", {
        category: "authz-list",
        actor: deps.ownerSub,
        actorKind: "user",
        agentId: rule.agentId,
        target: rule.host,
        detail: {
          ruleId: id,
          method: rule.method,
          ...auditedRulePath(rule.pathPattern),
        },
      });
      await reconvergeAgentL7Hosts(deps, rule.agentId);
    },

    async platformRule(agentId) {
      if (
        !deps.platformAccess ||
        !(await deps.isAgentOwnedBy(agentId, deps.ownerSub))
      )
        return { state: "unavailable" };
      return deps.platformAccess.state(agentId);
    },

    async restorePlatformRule(agentId) {
      if (!(await deps.isAgentOwnedBy(agentId, deps.ownerSub))) {
        logNotOwner(agentId, { surface: "egress-rule.platform-restore" });
        throw new TRPCError({ code: "NOT_FOUND", message: "agent not found" });
      }
      const row = await deps.platformAccess?.restore(agentId, deps.ownerSub);
      if (!row)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "this install serves no Environments",
        });
      securityLog("info", "egress_rule.create", {
        category: "authz-list",
        actor: deps.ownerSub,
        actorKind: "user",
        agentId,
        target: row.host,
        decision: "allow",
        detail: { ruleId: row.id, source: PLATFORM_ENVIRONMENTS_SOURCE },
      });
      return toView(row);
    },

    async childEgress(agentId): Promise<ChildEgressState> {
      if (
        !deps.childEgress ||
        !(await deps.isAgentOwnedBy(agentId, deps.ownerSub)) ||
        !(await deps.childEgress.available(agentId))
      )
        return { state: "unavailable" };
      return {
        state: (await deps.childEgress.isGranted(agentId)) ? "on" : "off",
      };
    },

    async setChildEgress(agentId, on) {
      if (!(await deps.isAgentOwnedBy(agentId, deps.ownerSub))) {
        logNotOwner(agentId, { surface: "egress-rule.child-egress" });
        throw new TRPCError({ code: "NOT_FOUND", message: "agent not found" });
      }
      if (!deps.childEgress || !(await deps.childEgress.available(agentId)))
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "this agent's sub-agents and Environments follow the toggle of the agent that launched them",
        });
      await deps.childEgress.set(agentId, on, deps.actor);
      securityLog("info", "egress_rule.child_egress", {
        category: "authz-list",
        actor: deps.ownerSub,
        actorKind: "user",
        agentId,
        decision: on ? "allow" : "deny",
      });
      return { state: on ? "on" : "off" };
    },

    async applyPreset(agentId: string, preset: EgressPreset) {
      if (!(await deps.isAgentOwnedBy(agentId, deps.ownerSub))) {
        logNotOwner(agentId, { surface: "egress-rule.preset" });
        throw new TRPCError({ code: "NOT_FOUND", message: "agent not found" });
      }
      if (!deps.presetSeeder) return;
      await deps.presetSeeder.seed(agentId, preset, deps.ownerSub);
      securityLog("info", "egress_rule.preset", {
        category: "authz-list",
        actor: deps.ownerSub,
        actorKind: "user",
        agentId,
        detail: { preset, ...(preset === "all" ? { unrestricted: true } : {}) },
      });
    },
  };
}
