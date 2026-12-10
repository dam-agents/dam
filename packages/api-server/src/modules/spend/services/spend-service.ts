import { TRPCError } from "@trpc/server";
import {
  connectionLimitRefusal,
  connectionLimitRule,
  formatSpendAmount,
  nextUtcMidnight,
  SPEND_SESSIONS_DEFAULT_LIMIT,
  type SessionCategory,
  type SpendCeilingView,
  type SpendLimitScope,
  type SpendLimitView,
  type SpendService,
  type SpendTotal,
} from "api-server-api";
import { match } from "ts-pattern";
import { emit, EventType } from "../../../events.js";
import {
  agentIdsOf,
  agentNames,
  foldBreakdown,
  labelAgents,
  labelCallingAgents,
  topSubAgents,
  type AgentLabels,
  type BreakdownRow,
} from "../domain/breakdown.js";
import { bindingOf } from "../domain/binding.js";
import { type DayRefusal, stoppedAgent } from "../domain/stopped.js";
import { utcDay } from "../domain/ledger.js";
import {
  ceilingCounter,
  limitCounter,
  limitEscalation,
  providersBeyond,
  readCeiling,
  readLimit,
  sameKindOn,
  sameScope,
  type SpendCeiling,
  type SpendLimit,
} from "../domain/limits.js";
import {
  grantBoundary,
  type ActingPrincipal,
} from "../../../core/escalation.js";
import { securityLog } from "../../../core/security-log.js";
import { foldTurns } from "../domain/turns.js";
import type { SpendUnit } from "../domain/units.js";
import type { SpendLedger } from "../infrastructure/spend-ledger.js";
import type { SpendLimits } from "../infrastructure/spend-limits.js";
import type { SpendCeilings } from "../infrastructure/spend-ceilings.js";
import { readSessionSpend, type SpawnedSubAgents } from "./session-spend.js";
import type { DayTotals, GrantedConnections } from "./spend-check.js";
import { readRangeOf, type ReadRange } from "../domain/read-window.js";

export interface SpendQuestionCloser {
  closePending(input: { ownerSub: string; limitId: string }): Promise<void>;
}

export interface AgentPayers {
  payerOf(agentId: string): Promise<string>;
}

export interface ConnectionNames {
  namesOf(ownerSub: string): Promise<ReadonlyMap<string, string>>;
}

export interface AgentNames {
  namesOf(ownerSub: string): Promise<ReadonlyMap<string, string>>;
}

export interface InvocationTasks {
  tasksOf(
    ownerSub: string,
    agentIds: readonly string[],
  ): Promise<ReadonlyMap<string, { name: string; task: string }>>;
}

export interface SessionCategories {
  categorize(
    agentIds: readonly string[],
    sessionIds: readonly string[],
  ): Promise<ReadonlyMap<string, SessionCategory>>;
}

export function createSpendService(deps: {
  ledger: SpendLedger;
  limits: SpendLimits;
  ceilings: SpendCeilings;
  totals: DayTotals;
  connections: GrantedConnections;
  questions: SpendQuestionCloser;
  payers: AgentPayers;
  sessions: SessionCategories;
  subAgents: SpawnedSubAgents;
  meteringStart(): Promise<Date>;
  isAgentOwnedBy(agentId: string, ownerSub: string): Promise<boolean>;
  connectionNames(): Promise<ReadonlyMap<string, string>>;
  liveAgentNames(): Promise<ReadonlyMap<string, string>>;
  lastKnownNames(
    agentIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>>;
  invocationTasks(
    agentIds: readonly string[],
  ): Promise<ReadonlyMap<string, { name: string; task: string }>>;
  ownerSub: string;
  agentBinding: readonly string[] | "*";
  /* UNIT_BOUNDARY_DESCRIPTION: who acts in this request, and whether a person signed in. A limit an Agent sets, or a person's API key sets on a sub-agent, is held to the limits of that sub-agent's parent. */
  acting: ActingPrincipal;
  signedIn: boolean;
}): SpendService {
  const requireOwned = async (agentId: string) => {
    if (!(await deps.isAgentOwnedBy(agentId, deps.ownerSub))) {
      throw new TRPCError({ code: "NOT_FOUND", message: "agent not found" });
    }
  };

  function refused(agentId: string, reason: string, message: string): never {
    securityLog("warn", "spend_limit.escalation_refused", {
      category: "authz-list",
      actor: deps.acting.principal.id,
      actorKind: deps.acting.principal.kind,
      agentId,
      decision: "deny",
      reason,
    });
    throw new TRPCError({ code: "FORBIDDEN", message });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the one place a limit on an Agent is held to its granting principal. A caller bounded by nothing, the owner signed in or a person's API key on an Agent with no parent, sets any limit. Any other caller, an Agent or a person's API key on a sub-agent, sets a limit only on a sub-agent of the boundary Agent, only while that sub-agent holds no model provider the boundary Agent lacks, and no higher than that Agent's own limit of the same kind. Removing a limit is not held to an amount: the sub-agent's spend counts against its parent's limits either way. */
  const checkEscalation = async (
    scope: Extract<SpendLimitScope, { kind: "agent" | "connection" }>,
    amountMicros: number | null,
  ) => {
    const { agentId } = scope;
    const boundary = await grantBoundary(deps.acting, deps.signedIn, agentId);
    if (boundary === null) return;
    if ((await deps.acting.parentOf(agentId)) !== boundary)
      refused(
        agentId,
        "not-its-parent",
        "An agent sets a spend limit only on its own sub-agent; its own limits are the owner's to set.",
      );
    const [beyond] = providersBeyond(
      await deps.connections.grantedTo(agentId),
      await deps.connections.grantedTo(boundary),
    );
    if (beyond !== undefined)
      refused(
        agentId,
        "provider-beyond-its-parent",
        `${agentId} holds a model provider that its parent ${boundary} does not hold, so only the owner, signed in, sets its spend limits.`,
      );
    if (amountMicros === null) return;
    const kind = sameKindOn(scope, boundary);
    const own =
      (
        await deps.limits.applying(
          { agentIds: [boundary], ownerSub: deps.ownerSub },
          utcDay(new Date()),
        )
      ).find((limit) => sameScope(limit.scope, kind)) ?? null;
    const refusal = limitEscalation({
      amountMicros,
      unit: await limitUnit(scope),
      own,
    });
    if (refusal !== null)
      refused(
        agentId,
        refusal.reason,
        `A sub-agent's spend limit is no higher than its parent's own limit of the same kind: ${boundary} has ${formatSpendAmount(refusal.own.amountMicros, refusal.own.unit)} a day. The owner, signed in, sets a higher one.`,
      );
  };

  const limitView = async (
    limit: SpendLimit,
    day: string,
  ): Promise<SpendLimitView> => {
    const reading = readLimit(
      limit,
      await deps.totals.spentToday(limitCounter(limit, day)),
    );
    return {
      id: limit.id,
      scope: limit.scope,
      unit: limit.unit,
      amountMicros: limit.amountMicros,
      extensions: limit.extensions,
      effectiveMicros: reading.effectiveMicros,
      spentMicros: reading.spentMicros,
      leftMicros: reading.leftMicros,
      state: reading.state,
    };
  };

  const ceilingView = async (
    ceiling: SpendCeiling,
    day: string,
  ): Promise<SpendCeilingView> => {
    const reading = readCeiling(
      ceiling,
      await deps.totals.spentToday(ceilingCounter(deps.ownerSub, day)),
    );
    return {
      amountMicros: ceiling.amountMicros,
      spentMicros: reading.spentMicros,
      state: reading.state,
      source: ceiling.source,
    };
  };

  const connectionUnit = (
    template: string | null,
    notFound: string,
  ): SpendUnit => {
    if (template === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: notFound });
    }
    const rule = connectionLimitRule(template);
    if (!rule.limitable) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: connectionLimitRefusal(rule),
      });
    }
    return rule.unit;
  };

  const limitUnit = (scope: SpendLimitScope): Promise<SpendUnit> =>
    match(scope)
      .with({ kind: "agent" }, { kind: "owner" }, () =>
        Promise.resolve<SpendUnit>("usd"),
      )
      .with({ kind: "connection" }, async ({ agentId, connectionId }) =>
        connectionUnit(
          await deps.connections.templateOf(agentId, connectionId),
          "the Connection is not granted to this agent",
        ),
      )
      .with({ kind: "owner-connection" }, async ({ connectionId }) =>
        connectionUnit(
          await deps.connections.ownedTemplateOf(deps.ownerSub, connectionId),
          "the Connection is not yours",
        ),
      )
      .exhaustive();

  /* UNIT_BOUNDARY_DESCRIPTION: the one write of a limit, for an Agent's limit and for a limit for all agents: it sets or clears the limit, closes the question that asked about it, and says that the limits changed. Each caller has decided before it whether the write is allowed. */
  const writeLimit = async (
    scope: SpendLimitScope,
    amountMicros: number | null,
  ): Promise<void> => {
    const limitId =
      amountMicros === null
        ? await deps.limits.clear(deps.ownerSub, scope)
        : await deps.limits.set({
            ownerSub: deps.ownerSub,
            scope,
            unit: await limitUnit(scope),
            amountMicros,
          });
    if (limitId !== null) {
      await deps.questions.closePending({ ownerSub: deps.ownerSub, limitId });
    }
    emit({ type: EventType.SpendLimitsChanged, ownerSub: deps.ownerSub });
  };

  const scopedAgents = (agentId: string | undefined) =>
    agentId ? [agentId] : deps.agentBinding === "*" ? null : deps.agentBinding;

  const categoriesOf = async (rows: readonly BreakdownRow[]) => {
    const withSession = rows.filter((row) => row.sessionId);
    if (withSession.length === 0) return new Map<string, SessionCategory>();
    return deps.sessions.categorize(
      [...new Set(withSession.map((row) => row.callingAgentId || row.payer))],
      [...new Set(withSession.map((row) => row.sessionId))],
    );
  };

  const labelsOf = async (
    agentIds: readonly string[],
    callingAgentIds: readonly string[],
  ): Promise<AgentLabels> => {
    const [liveNames, invocationTasks, lastKnownNames] = await Promise.all([
      deps.liveAgentNames(),
      deps.invocationTasks(callingAgentIds),
      deps.lastKnownNames(agentIds),
    ]);
    const tasks = [...invocationTasks];
    return {
      names: agentNames({
        subAgentNames: new Map(
          tasks.flatMap(([id, { name }]) =>
            name ? [[id, name] as const] : [],
          ),
        ),
        liveNames,
        lastKnownNames,
      }),
      tasks: new Map(tasks.map(([id, { task }]) => [id, task])),
    };
  };

  return {
    async daily({ agentId, from, to }) {
      return deps.ledger.daily({
        ownerSub: deps.ownerSub,
        agentIds: scopedAgents(agentId),
        from,
        to,
      });
    },

    async breakdown(input) {
      const { agentId } = input;
      const range: Partial<ReadRange> & { from: string; to: string } =
        "at" in input
          ? readRangeOf(
              input.at,
              new Date(),
              await deps.meteringStart(),
              await deps.ledger.callDetailSince(),
            )
          : { from: input.from, to: input.to };
      const { from, to, at } = range;
      const payer = agentId ? await deps.payers.payerOf(agentId) : undefined;
      const scope = !agentId ? "owner" : payer === agentId ? "payer" : "caller";
      const [rows, connectionNames] = await Promise.all([
        deps.ledger.breakdownRows({
          ownerSub: deps.ownerSub,
          agentIds: scopedAgents(payer),
          ...(scope === "caller" && { callingAgentId: agentId }),
          from,
          to,
          ...(at && { at }),
        }),
        deps.connectionNames(),
      ]);
      const breakdown = foldBreakdown({
        from,
        to,
        rows,
        connectionNames,
        sessionCategories: await categoriesOf(rows),
        scope,
      });
      const labelled = labelAgents(
        breakdown,
        await labelsOf(
          agentIdsOf([...breakdown.byAgent, ...breakdown.byCallingAgent]),
          agentIdsOf(breakdown.byCallingAgent),
        ),
      );
      return range.window ? { ...labelled, window: range.window } : labelled;
    },

    async subAgents({ agentId, from, to, limit }) {
      if ((await deps.payers.payerOf(agentId)) !== agentId) {
        return { count: 0, rows: [] };
      }
      const top = topSubAgents(
        await deps.ledger.breakdownRows({
          ownerSub: deps.ownerSub,
          agentIds: scopedAgents(agentId),
          from,
          to,
        }),
        limit,
      );
      const agentIds = agentIdsOf(top.rows);
      return {
        count: top.count,
        rows: labelCallingAgents(top.rows, await labelsOf(agentIds, agentIds)),
      };
    },

    async sessions({ agentId, from, to, at, sessionIds, limit }) {
      const range = at
        ? readRangeOf(
            at,
            new Date(),
            await deps.meteringStart(),
            await deps.ledger.callDetailSince(),
          )
        : null;
      const sessions = await readSessionSpend(deps, {
        ownerSub: deps.ownerSub,
        agentId,
        from: range?.from ?? from ?? utcDay(await deps.meteringStart()),
        to: range?.to ?? to ?? utcDay(new Date()),
        ...(range?.at && { at: range.at }),
        ...(sessionIds && { sessionIds }),
        limit: limit ?? SPEND_SESSIONS_DEFAULT_LIMIT,
      });
      return range ? { ...sessions, window: range.window } : sessions;
    },

    async turns({ agentId, sessionId, windows }) {
      const rows = await deps.ledger.turnWindows({
        ownerSub: deps.ownerSub,
        callingAgentId: agentId,
        ...(sessionId && { sessionId }),
        windows,
      });
      return foldTurns(windows, rows);
    },

    async calls({ agentId, routerCallIds }) {
      const subAgentIds = await deps.subAgents.spawnSessions(agentId);
      return {
        calls: await deps.ledger.callCosts({
          ownerSub: deps.ownerSub,
          callingAgentIds: [agentId, ...subAgentIds.keys()],
          routerCallIds,
        }),
      };
    },

    async metering() {
      const startedAt = await deps.meteringStart();
      return {
        startedAt: startedAt.toISOString(),
        startDay: utcDay(startedAt),
      };
    },

    async status(input) {
      const now = new Date();
      const day = utcDay(now);
      const agentId = input?.agentId;
      if (agentId) await requireOwned(agentId);
      const counted = agentId
        ? [...new Set([agentId, await deps.payers.payerOf(agentId)])]
        : [];
      const [
        limits,
        ceiling,
        rows,
        byConnection,
        ownerByConnection,
        granted,
        names,
      ] = await Promise.all([
        deps.limits.applying(
          { agentIds: counted, ownerSub: deps.ownerSub },
          day,
        ),
        deps.ceilings.forOwner(deps.ownerSub),
        agentId
          ? []
          : deps.ledger.daily({
              ownerSub: deps.ownerSub,
              agentIds: scopedAgents(undefined),
              from: day,
              to: day,
            }),
        agentId
          ? deps.ledger.byConnection({
              ownerSub: deps.ownerSub,
              agentId,
              day,
            })
          : [],
        deps.agentBinding === "*"
          ? deps.ledger.byConnection({
              ownerSub: deps.ownerSub,
              agentId: null,
              day,
            })
          : [],
        agentId ? deps.connections.grantedTo(agentId) : [],
        agentId ? deps.connectionNames() : new Map<string, string>(),
      ]);
      const spent = new Map<string, SpendTotal>();
      for (const row of agentId ? byConnection : rows) {
        const total = spent.get(row.unit) ?? {
          unit: row.unit,
          costMicros: 0,
          estimatedCalls: 0,
          awaitingCalls: 0,
        };
        total.costMicros += row.costMicros;
        total.estimatedCalls += row.estimatedCalls;
        total.awaitingCalls += row.awaitingCalls;
        spent.set(row.unit, total);
      }
      const limitViews = await Promise.all(
        limits.map((limit) => limitView(limit, day)),
      );
      const ceilingReading = ceiling ? await ceilingView(ceiling, day) : null;
      return {
        day,
        resetsAt: nextUtcMidnight(now).toISOString(),
        limits: limitViews,
        ceiling: ceilingReading,
        spent: [...spent.values()],
        spentByConnection: byConnection,
        ownerSpentByConnection: ownerByConnection,
        binding: agentId
          ? bindingOf({
              agentIds: counted,
              limits: limitViews,
              ceiling: ceilingReading,
              connections: granted.flatMap(({ connectionId, templateId }) => {
                const rule = connectionLimitRule(templateId);
                return rule.limitable
                  ? [
                      {
                        connectionId,
                        name: names.get(connectionId) ?? connectionId,
                        unit: rule.unit,
                      },
                    ]
                  : [];
              }),
            })
          : [],
      };
    },

    async stopped() {
      const now = new Date();
      const day = utcDay(now);
      const seen = scopedAgents(undefined);
      const [refusals, ceiling, names] = await Promise.all([
        deps.ledger.refusals({ ownerSub: deps.ownerSub, agentIds: seen, day }),
        deps.ceilings.forOwner(deps.ownerSub),
        deps.connectionNames(),
      ]);
      /* UNIT_BOUNDARY_DESCRIPTION: a refused call is read for its payer and, when another Agent made it, for that Agent too: each of them is stopped while a limit that counts the call is reached. The limits read for an Agent are its own and, for a sub-agent, its parent's. Only the Agents the caller sees are listed. */
      const byAgent = new Map<
        string,
        { counted: Set<string>; refusals: DayRefusal[] }
      >();
      for (const refusal of refusals) {
        const { payerAgentId: payer, callingAgentId: caller } = refusal;
        for (const agentId of new Set([payer, caller || payer])) {
          if (seen !== null && !seen.includes(agentId)) continue;
          const entry = byAgent.get(agentId) ?? {
            counted: new Set<string>(),
            refusals: [],
          };
          entry.counted.add(agentId).add(payer);
          entry.refusals.push(refusal);
          byAgent.set(agentId, entry);
        }
      }
      const ceilingReading =
        ceiling && byAgent.size > 0 ? await ceilingView(ceiling, day) : null;
      const agents = await Promise.all(
        [...byAgent].map(async ([agentId, entry]) => {
          const limits = await deps.limits.applying(
            { agentIds: [...entry.counted], ownerSub: deps.ownerSub },
            day,
          );
          return stoppedAgent({
            agentId,
            refusals: entry.refusals,
            limits: await Promise.all(
              limits.map((limit) => limitView(limit, day)),
            ),
            ceiling: ceilingReading,
            connectionNames: names,
          });
        }),
      );
      return {
        resetsAt: nextUtcMidnight(now).toISOString(),
        agents: agents.filter((agent) => agent !== null),
      };
    },

    async setLimit({ scope, amountMicros }) {
      await requireOwned(scope.agentId);
      await checkEscalation(scope, amountMicros);
      await writeLimit(scope, amountMicros);
    },

    async setAccountLimit({ scope, amountMicros }) {
      if (deps.acting.principal.kind === "agent") {
        refused(
          deps.acting.principal.id,
          "all-agents",
          "A spend limit for all agents is the owner's to set.",
        );
      }
      await writeLimit(scope, amountMicros);
    },
  };
}
