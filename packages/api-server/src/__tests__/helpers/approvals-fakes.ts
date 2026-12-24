import type { ToolAccessGate } from "../../modules/approvals/services/tool-access-gate.js";
import type { RequestBounds } from "../../modules/approvals/services/request-bounds.js";
import type { ToolCallLabels } from "../../modules/approvals/services/tool-call-hold.js";
import type { ApprovalsRepository } from "../../modules/approvals/infrastructure/approvals-repository.js";
import {
  createApprovalsService,
  type EgressRuleWriter,
} from "../../modules/approvals/services/approvals-service.js";
import type { RedisBus, BusListener } from "../../core/redis-bus.js";
import type { PendingApprovalRow } from "../../modules/approvals/domain/types.js";

// TEST_OVERVIEW: the bounds of an egress check whose suite is about the check itself: every request stays within them.
export const noBounds: RequestBounds = {
  parent: async () => ({ kind: "within" }),
  grants: async () => null,
};

export interface FakeRepo {
  repo: ApprovalsRepository;
  rows: PendingApprovalRow[];
  inserts: number;
  expirePendingCalls: string[];
  setInitial(row: PendingApprovalRow): void;
  resolve(
    id: string,
    verdict: "allow" | "deny" | "allow_once" | "deny_once",
  ): void;
}

export function makeFakeApprovalsRepo(): FakeRepo {
  const rows: PendingApprovalRow[] = [];
  const expirePendingCalls: string[] = [];
  let inserts = 0;
  const buildRow = (
    input: Parameters<ApprovalsRepository["insertPending"]>[0],
    extra: Partial<PendingApprovalRow> = {},
  ): PendingApprovalRow => ({
    id: input.id,
    type: input.type,
    agentId: input.agentId,
    ownerSub: input.ownerSub,
    sessionId: input.sessionId,
    payload: input.payload,
    createdAt: new Date(),
    expiresAt: input.expiresAt,
    resolvedAt: null,
    verdict: null,
    decidedBy: null,
    status: "pending",
    deliveredAt: null,
    ...(input.ownerRoute !== undefined && { ownerRoute: input.ownerRoute }),
    ...extra,
  });
  const repo: ApprovalsRepository = {
    insertIfAbsent: async (input) => {
      if (rows.some((r) => r.id === input.id)) return false;
      rows.push(buildRow(input));
      return true;
    },
    insertSettled: async (input, settlement) => {
      if (rows.some((r) => r.id === input.id)) return false;
      const now = new Date();
      rows.push(
        buildRow(input, {
          createdAt: now,
          resolvedAt: now,
          verdict: settlement.status === "resolved" ? settlement.verdict : null,
          decidedBy: "in-session",
          status: settlement.status,
          deliveredAt: now,
        }),
      );
      return true;
    },
    insertPending: async (input) => {
      inserts++;
      if (rows.some((r) => r.id === input.id)) return false;
      rows.push(buildRow(input));
      return true;
    },
    getPending: async (id) => {
      const row = rows.find((r) => r.id === id);
      return row ? { ...row } : null;
    },
    findActivePendingWebSearch: async ({ agentId, key, parentAgentId }) =>
      rows.find(
        (r) =>
          r.agentId === agentId &&
          r.status === "pending" &&
          r.payload.kind === "web_search" &&
          r.payload.key === key &&
          (r.payload.parentAgentId ?? null) === parentAgentId,
      ) ?? null,
    findActivePendingSlackPost: async () => null,
    findActivePendingMcpToolCall: async ({ agentId, key }) =>
      rows.find(
        (r) =>
          r.agentId === agentId &&
          r.status === "pending" &&
          r.payload.kind === "mcp_tool_call" &&
          r.payload.key === key &&
          r.expiresAt > new Date(),
      ) ?? null,
    consumeAllowOnce: async (target) => {
      const sameShape = (r: PendingApprovalRow) => {
        if ("id" in target) return r.id === target.id;
        const { shape } = target;
        const shaped =
          shape.type === "ext_authz"
            ? r.payload.kind === "ext_authz" &&
              r.payload.host === shape.host &&
              r.payload.port === shape.port &&
              r.payload.method === shape.method &&
              r.payload.path === shape.path &&
              (r.payload.parentAgentId ?? null) === shape.parentAgentId
            : shape.type === "web_search"
              ? r.payload.kind === "web_search" &&
                r.payload.key === shape.key &&
                (r.payload.parentAgentId ?? null) === shape.parentAgentId
              : r.payload.kind === shape.type && r.payload.key === shape.key;
        return (
          shaped &&
          r.agentId === target.agentId &&
          (r.resolvedAt?.getTime() ?? 0) > target.answeredSince.getTime() &&
          (!target.unexpired || r.expiresAt > new Date())
        );
      };
      const row = rows
        .filter(
          (r) =>
            r.status === "resolved" &&
            r.verdict === "allow_once" &&
            r.deliveredAt === null &&
            sameShape(r),
        )
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
      if (!row) return null;
      row.deliveredAt = new Date();
      return row.id;
    },
    consumeDenyOnce: async ({ agentId, key }) => {
      const row = rows
        .filter(
          (r) =>
            r.status === "resolved" &&
            r.verdict === "deny_once" &&
            r.deliveredAt === null &&
            r.agentId === agentId &&
            r.payload.kind === "web_search" &&
            r.payload.key === key &&
            r.expiresAt > new Date(),
        )
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
      if (!row) return null;
      row.deliveredAt = new Date();
      return row.id;
    },
    findActivePendingExtAuthz: async ({
      agentId,
      host,
      port,
      method,
      path,
      contentKey,
      parentAgentId,
    }) => {
      return (
        rows.find(
          (r) =>
            r.agentId === agentId &&
            r.status === "pending" &&
            r.type === "ext_authz" &&
            r.payload.kind === "ext_authz" &&
            r.payload.contentKey === contentKey &&
            r.payload.host === host &&
            r.payload.port === port &&
            r.payload.method === method &&
            r.payload.path === path &&
            (r.payload.parentAgentId ?? null) === parentAgentId,
        ) ?? null
      );
    },
    listPendingForOwner: async (ownerSub, opts) =>
      rows.filter(
        (r) =>
          r.ownerSub === ownerSub && r.status === (opts?.status ?? "pending"),
      ),
    listPendingForInstance: async (agentId, opts) =>
      rows.filter(
        (r) =>
          r.agentId === agentId && r.status === (opts?.status ?? "pending"),
      ),
    resolvePending: async (id, verdict, decidedBy, opts) => {
      const row = rows.find((r) => r.id === id && r.status === "pending");
      if (!row) return false;
      row.status = "resolved";
      row.verdict = verdict;
      row.decidedBy = decidedBy;
      row.resolvedAt = new Date();
      if (opts?.markDelivered) row.deliveredAt = new Date();
      return true;
    },
    resolveExpired: async (id, verdict, decidedBy) => {
      const row = rows.find((r) => r.id === id && r.status === "expired");
      if (!row) return false;
      row.status = "resolved";
      row.verdict = verdict;
      row.decidedBy = decidedBy;
      row.resolvedAt = new Date();
      row.deliveredAt = new Date();
      return true;
    },
    markDelivered: async (id) => {
      const row = rows.find(
        (r) => r.id === id && r.status === "resolved" && r.deliveredAt === null,
      );
      if (row) row.deliveredAt = new Date();
    },
    correctResolvedVerdict: async (id, verdict) => {
      const row = rows.find((r) => r.id === id && r.status === "resolved");
      if (!row || row.verdict === verdict) return false;
      row.verdict = verdict;
      return true;
    },
    listResolvedUndelivered: async () => [],
    listPendingRouted: async () => [],
    countSince: async () => 0,
    raiseRoute: async () => false,
    clearRefusal: async () => false,
    expirePending: async (id) => {
      expirePendingCalls.push(id);
      const row = rows.find((r) => r.id === id && r.status === "pending");
      if (!row) return false;
      row.status = "expired";
      return true;
    },
    expireOverdue: async () => [],
    deleteForAgent: async () => {},
    listDistinctAgentIds: async () => [],
  };
  return {
    repo,
    rows,
    get inserts() {
      return inserts;
    },
    expirePendingCalls,
    setInitial(row) {
      rows.push(row);
    },
    resolve(id, verdict) {
      const row = rows.find((r) => r.id === id);
      if (!row) return;
      row.status = "resolved";
      row.verdict = verdict;
      row.resolvedAt = new Date();
    },
  } as FakeRepo;
}

export interface FakeBus {
  bus: RedisBus;
  publishes: { channel: string; payload: string }[];
  fire(channel: string, payload: string): void;
}

export function makeFakeApprovalsBus(): FakeBus {
  const subs = new Map<string, Set<BusListener>>();
  const publishes: { channel: string; payload: string }[] = [];
  const publish = async (channel: string, payload: string) => {
    publishes.push({ channel, payload });
  };
  return {
    bus: {
      publish,
      publishNow: publish,
      subscribe: (channel, listener) => {
        let set = subs.get(channel);
        if (!set) {
          set = new Set();
          subs.set(channel, set);
        }
        set.add(listener);
        return () => {
          set!.delete(listener);
        };
      },
      close: async () => {},
    },
    publishes,
    fire(channel, payload) {
      const set = subs.get(channel);
      if (!set) return;
      for (const fn of set) fn(payload);
    },
  };
}

export const noToolAccessLimit: ToolAccessGate = {
  check: async () => ({ kind: "pass", connectionIds: [] }),
  stillHeld: async () => true,
};

export const noToolCallLabels: ToolCallLabels = {
  targetLabel: async () => null,
};

export function allowMethods<T extends object>(
  target: T,
  allowed: readonly (keyof T)[],
): T {
  const allowedSet = new Set<PropertyKey>(allowed);
  const overrides: Partial<T> = {};
  return new Proxy(overrides, {
    get(obj, key) {
      if (!allowedSet.has(key)) {
        throw new Error(`Unexpected dependency: ${String(key)}`);
      }
      if (key in obj) return Reflect.get(obj, key);
      return Reflect.get(target, key);
    },
    set(obj, key, value) {
      if (!allowedSet.has(key)) {
        throw new Error(`Unexpected dependency: ${String(key)}`);
      }
      return Reflect.set(obj, key, value);
    },
  }) as T;
}

export function makePendingApprovalRow(
  overrides: Partial<PendingApprovalRow> = {},
): PendingApprovalRow {
  return {
    id: "appr-1",
    type: "ext_authz",
    agentId: "agent-1",
    ownerSub: "owner-1",
    sessionId: null,
    payload: {
      kind: "ext_authz",
      host: "api.example.com",
      method: "GET",
      path: "/v1/data",
    },
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
    resolvedAt: null,
    verdict: null,
    decidedBy: null,
    status: "pending",
    deliveredAt: null,
    ...overrides,
  };
}

type WrittenRule = Parameters<EgressRuleWriter["insertForEach"]>[1] & {
  agentId: string;
};

export function fakeRuleWriter(
  onWrite: (rule: WrittenRule) => void = () => {},
): EgressRuleWriter {
  return {
    insertForEach: async (agentIds, rule) => ({
      kind: "written",
      rules: agentIds.map((agentId) => {
        onWrite({ agentId, ...rule });
        return {
          kind: "inserted",
          row: {
            id: `rule-${agentId}`,
            verdict: rule.verdict,
            source: "inbox",
          },
        };
      }),
    }),
  };
}

export function makeTestApprovalsService(
  overrides: Partial<Parameters<typeof createApprovalsService>[0]> & {
    repo: ApprovalsRepository;
  },
) {
  return createApprovalsService({
    webSearchRuleWriter: { write: async () => {} },
    egressRuleWriter: fakeRuleWriter(),
    wrapperFrameSender: { send: async () => {} },
    isAgentOwnedBy: async () => true,
    ownerSub: "owner-1",
    actor: "owner-1",
    actorEmail: null,
    agentBinding: "*",
    ...overrides,
  });
}
