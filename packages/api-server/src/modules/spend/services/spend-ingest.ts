import { formatError } from "../../../core/format-error.js";
import { getLogger } from "../../../core/logger.js";
import { emit, EventType } from "../../../events.js";
import {
  measureCall,
  type CallRecord,
  type EstimateReason,
} from "../domain/call.js";
import { proxyCostDifference } from "../domain/cost.js";
import {
  amountsDelta,
  daysBefore,
  isZero,
  mapAmounts,
  utcDay,
  NO_SESSION,
  PLATFORM_SEARCH_CONNECTION,
  PLATFORM_SEARCH_MODEL,
  PLATFORM_SEARCH_PROVIDER,
  UNKNOWN_CONNECTION,
  UNKNOWN_MODEL,
  type CallAmounts,
  type SpendRow,
} from "../domain/ledger.js";
import { LISTED_PROVIDERS, type PriceBook } from "../domain/prices.js";
import { AWAITING_SOURCE } from "../domain/reprice.js";
import { payingProvider, unitOf } from "../domain/units.js";
import type { CallMeta, CallStates } from "../infrastructure/call-states.js";
import type { DayCounters } from "../infrastructure/day-counters.js";
import type { PriceMetrics } from "../infrastructure/price-metrics.js";
import { createCountDay } from "./count-day.js";
import type { AgentPayers } from "./spend-service.js";
import type { SpendLedger } from "../infrastructure/spend-ledger.js";

export interface AgentOwners {
  ownerOf(agentId: string): Promise<string | null>;
}

export interface SessionOwnership {
  has(agentId: string, sessionId: string): Promise<boolean>;
}

export type StartedCall = CallMeta & { readonly callId: string };

interface SettledAt {
  readonly startedAt: Date;
  readonly routerCallId?: string | null;
  readonly sessionId?: string | null;
  readonly priceSource: string;
  readonly priceModel: string;
  readonly estimateReasons: readonly string[];
}

export interface PriceRequests {
  requestRead(connectionId: string): void;
}

// UNIT_BOUNDARY_DESCRIPTION: one search the platform's own search tool ran on the install's search key. `payer` is the agent whose owner pays, as for a model call, and `agentId` the agent that searched.
export interface PlatformSearchRecord {
  readonly searchId: string;
  readonly agentId: string;
  readonly payer: string;
  readonly sessionId: string | null;
  readonly at: Date;
}

export interface SpendIngest {
  callStarted(call: StartedCall): Promise<void>;
  record(record: CallRecord): Promise<void>;
  recordPlatformSearch(search: PlatformSearchRecord): Promise<void>;
  settleUnrecordedCalls(): Promise<void>;
  bookStampedCalls(): Promise<void>;
}

const UNRECORDED_AFTER_MS = 60 * 60 * 1000;
const UNRECORDED_BATCH = 500;
const STAMPED_BOOKING_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;
const STAMPED_BOOKING_BATCH = 200;
const REFERENCE_DAYS = 7;
const PROXY_COST_TOLERANCE = 0.05;

const stampsOf = (
  call: Pick<CallMeta, "sessionId" | "harness" | "routerCallId"> | null,
) => ({
  sessionId: call?.sessionId ?? null,
  harness: call?.harness ?? null,
  routerCallId: call?.routerCallId ?? null,
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: the stamp comes from the agent's machine, so a
 * Session counts only when the calling agent reported it to the Session
 * directory; any other stamp, or a failed check, counts as no Session. The
 * split is for display only, so the check never loses a call's spend.
 */
export async function checkedSession(
  sessions: SessionOwnership,
  agentId: string,
  sessionId: string | null,
): Promise<string> {
  if (!agentId || !sessionId) return NO_SESSION;
  try {
    return (await sessions.has(agentId, sessionId)) ? sessionId : NO_SESSION;
  } catch (err) {
    getLogger().warn(
      { agentId, sessionId, reason: formatError(err) },
      "spend.session_check_failed",
    );
    return NO_SESSION;
  }
}

export function createSpendIngest(deps: {
  priceBook: () => PriceBook;
  calls: CallStates;
  ledger: SpendLedger;
  counters: DayCounters;
  owners: AgentOwners;
  payers: AgentPayers;
  sessions: SessionOwnership;
  metrics: PriceMetrics;
  prices: PriceRequests;
  platformSearchMicros: number;
}): SpendIngest {
  const log = () => getLogger();

  const countDay = createCountDay(deps);

  const putCall = (
    callId: string,
    row: SpendRow,
    amounts: CallAmounts,
    call: SettledAt,
  ) =>
    deps.ledger
      .putCall({
        callId,
        routerCallId: call.routerCallId ?? "",
        callingAgentId: row.callingAgentId,
        ownerSub: row.ownerSub,
        payer: row.payer,
        sessionId: row.sessionId,
        stampedSessionId:
          row.sessionId === NO_SESSION ? (call.sessionId ?? "") : "",
        connectionId: row.connectionId,
        providerTemplate: row.provider,
        model: row.model,
        startedAt: call.startedAt,
        unit: row.unit,
        costMicros: amounts.costMicros,
        uncachedInputTokens: amounts.uncachedInputTokens,
        outputTokens: amounts.outputTokens,
        cacheReadTokens: amounts.cacheReadTokens,
        cacheWrite5mTokens: amounts.cacheWrite5mTokens,
        cacheWrite1hTokens: amounts.cacheWrite1hTokens,
        webSearches: amounts.webSearches,
        durationMs: amounts.durationMs,
        estimated: amounts.estimatedCalls > 0,
        priceSource: call.priceSource,
        priceModel: call.priceModel,
        estimateReasons: call.estimateReasons,
      })
      .catch((err: unknown) =>
        log().warn(
          { callId, reason: formatError(err) },
          "spend.call_row_not_written",
        ),
      );

  const settle = async (
    callId: string,
    row: SpendRow,
    amounts: CallAmounts,
    final: boolean,
    call: SettledAt,
  ): Promise<boolean> => {
    const applied = await deps.calls.apply(callId, row, amounts, final);
    if (!applied) return false;
    const delta = amountsDelta(amounts, applied.previous);
    if (final || !isZero(delta)) {
      try {
        await deps.ledger.add(
          applied.row,
          delta,
          final ? amounts.costMicros : 0,
        );
      } catch (err) {
        await deps.calls.restore(callId, applied).catch(() => {});
        throw err;
      }
      if (delta.costMicros !== 0) await countDay(applied.row, delta.costMicros);
    }
    if (!final) return false;
    await deps.calls.release(callId, applied.row.callingAgentId || null);
    await putCall(callId, applied.row, amounts, call);
    return !applied.previousFinal;
  };

  const referenceCost = async (row: SpendRow) => {
    const within = (from: string) =>
      deps.ledger.highestCall({
        payer: row.payer,
        connectionId: row.connectionId,
        from,
        to: row.day,
      });
    const today = await within(row.day);
    const highest =
      today !== null && today > 0
        ? today
        : await within(daysBefore(row.day, REFERENCE_DAYS - 1));
    if (highest === null) {
      log().warn(
        { payer: row.payer, connectionId: row.connectionId, day: row.day },
        "spend.estimate_without_reference",
      );
    }
    return highest ?? 0;
  };

  const logEstimate = (
    callId: string,
    row: SpendRow,
    amounts: CallAmounts,
    detail: {
      readonly sessionId: string | null;
      readonly harness: string | null;
      readonly routerCallId: string | null;
      readonly reasons: readonly EstimateReason[];
      readonly referenceCost: boolean;
      readonly dialect?: string;
      readonly status?: number | null;
      readonly replyBytes?: number | null;
      readonly complete?: boolean;
    },
  ) =>
    log().info(
      {
        callId,
        agentId: row.callingAgentId,
        payer: row.payer,
        subAgent: row.callingAgentId !== row.payer,
        connectionId: row.connectionId,
        provider: row.provider,
        model: row.model,
        unit: row.unit,
        costMicros: amounts.costMicros,
        uncachedInputTokens: amounts.uncachedInputTokens,
        outputTokens: amounts.outputTokens,
        durationMs: amounts.durationMs,
        ...detail,
      },
      "spend.call_estimated",
    );

  const ownerOf = async (record: CallRecord, payer: string) =>
    (await deps.owners.ownerOf(payer)) ??
    (await deps.calls.read(record.callId))?.meta?.ownerSub ??
    (await deps.owners.ownerOf(record.agentId));

  const settleUnrecorded = async (callId: string) => {
    if (!(await deps.calls.release(callId, null))) return;
    try {
      await settleReleased(callId);
    } catch (err) {
      await deps.calls.reclaim(callId).catch(() => {});
      throw err;
    }
  };

  const settleReleased = async (callId: string) => {
    const state = await deps.calls.read(callId);
    if (!state || state.final) return;
    if (state.row) {
      const amounts = { ...state.amounts, estimatedCalls: 1 };
      const awaiting = amounts.awaitingCalls > 0;
      const reasons: EstimateReason[] = awaiting
        ? ["awaiting-price", "record-missing"]
        : ["record-missing"];
      const settled = await settle(callId, state.row, amounts, true, {
        startedAt:
          state.meta?.startedAt ?? new Date(`${state.row.day}T00:00:00Z`),
        routerCallId: state.meta?.routerCallId ?? null,
        sessionId: state.meta?.sessionId ?? null,
        priceSource: awaiting ? AWAITING_SOURCE : "estimate",
        priceModel: state.row.model,
        estimateReasons: reasons,
      });
      if (settled)
        logEstimate(callId, state.row, amounts, {
          ...stampsOf(state.meta),
          reasons,
          referenceCost: false,
        });
      return;
    }
    if (!state.meta) return;
    const { provider } = payingProvider(state.meta.providers);
    const row: SpendRow = {
      day: utcDay(state.meta.startedAt),
      payer: state.meta.payer,
      ownerSub: state.meta.ownerSub,
      connectionId: state.meta.connectionId ?? UNKNOWN_CONNECTION,
      model: UNKNOWN_MODEL,
      sessionId: await checkedSession(
        deps.sessions,
        state.meta.agentId,
        state.meta.sessionId,
      ),
      callingAgentId: state.meta.agentId,
      provider,
      unit: unitOf(provider),
    };
    const cost = await referenceCost(row);
    const estimate = mapAmounts((field) =>
      field === "costMicros"
        ? cost
        : field === "calls" || field === "estimatedCalls"
          ? 1
          : 0,
    );
    const settled = await settle(callId, row, estimate, true, {
      startedAt: state.meta.startedAt,
      routerCallId: state.meta.routerCallId ?? null,
      sessionId: state.meta.sessionId ?? null,
      priceSource: "estimate",
      priceModel: "",
      estimateReasons: ["record-missing", "usage-missing"],
    });
    if (settled)
      logEstimate(callId, row, estimate, {
        ...stampsOf(state.meta),
        reasons: ["record-missing", "usage-missing"],
        referenceCost: true,
      });
  };

  const bookStamp = async (
    {
      callingAgentId,
      sessionId,
    }: { callingAgentId: string; sessionId: string },
    since: Date,
  ): Promise<void> => {
    if (
      (await checkedSession(deps.sessions, callingAgentId, sessionId)) ===
      NO_SESSION
    )
      return;
    try {
      const moved = await deps.ledger.bookCalls({
        callingAgentId,
        sessionId,
        since,
      });
      for (const callId of moved)
        await deps.calls.rebook(callId, sessionId).catch(() => {});
      if (moved.length > 0)
        log().info(
          { agentId: callingAgentId, sessionId, calls: moved.length },
          "spend.calls_booked_late",
        );
    } catch (err) {
      log().error(
        { agentId: callingAgentId, sessionId, reason: formatError(err) },
        "spend.late_booking_failed",
      );
    }
  };

  return {
    async callStarted(call) {
      await deps.calls
        .started(call.callId, call)
        .catch((err: unknown) =>
          log().warn(
            { callId: call.callId, reason: formatError(err) },
            "spend.call_start_not_noted",
          ),
        );
    },

    /* UNIT_BOUNDARY_DESCRIPTION: books one platform search: one web search at the install's price per search, in dollars, under the platform search's own Connection, provider and model names. It goes through the same settle step as a model call, so the day's totals, the limits' counters and the call list all see it. A search is not a model call, so nothing here reads a price book or a usage report, and nothing asks whether the owner is over a limit: a platform search is recorded, not limited. */
    async recordPlatformSearch(search) {
      const ownerSub =
        (await deps.owners.ownerOf(search.payer)) ??
        (await deps.owners.ownerOf(search.agentId));
      if (!ownerSub) {
        log().warn(
          { callId: search.searchId, payer: search.payer },
          "spend.record_without_owner",
        );
        return;
      }
      const row: SpendRow = {
        day: utcDay(search.at),
        payer: search.payer,
        ownerSub,
        connectionId: PLATFORM_SEARCH_CONNECTION,
        model: PLATFORM_SEARCH_MODEL,
        sessionId: await checkedSession(
          deps.sessions,
          search.agentId,
          search.sessionId,
        ),
        callingAgentId: search.agentId,
        provider: PLATFORM_SEARCH_PROVIDER,
        unit: "usd",
      };
      const amounts = mapAmounts((field) =>
        field === "costMicros"
          ? deps.platformSearchMicros
          : field === "webSearches" || field === "calls"
            ? 1
            : 0,
      );
      await settle(search.searchId, row, amounts, true, {
        startedAt: search.at,
        sessionId: search.sessionId,
        priceSource: "override",
        priceModel: PLATFORM_SEARCH_MODEL,
        estimateReasons: [],
      });
    },

    /* UNIT_BOUNDARY_DESCRIPTION: the payer of a recorded call is decided here from the calling Agent alone, by the api-server's own record of who pays for that Agent, so the ledger books a sub-agent's call to its parent whatever the record says. */
    async record(record) {
      const payer = await deps.payers.payerOf(record.agentId);
      if (record.final)
        emit({
          type: EventType.GatewayCallEnded,
          payer,
          providers: record.providers,
          status: record.status,
          refusedByGate: record.refusedByGate,
          endedAt: new Date(record.startedAt.getTime() + record.durationMs),
          callingAgentId: record.agentId,
          sessionId: record.sessionId,
        });
      const measure = measureCall(record, deps.priceBook());
      if (measure.kind === "skip") {
        await deps.calls
          .heard(record.callId)
          .catch((err: unknown) =>
            log().warn(
              { callId: record.callId, reason: formatError(err) },
              "spend.call_heard_not_noted",
            ),
          );
        return;
      }
      if (measure.kind === "forget") {
        await deps.calls.forget(record.callId, record.agentId || null);
        return;
      }
      const ownerSub = await ownerOf(record, payer);
      if (!ownerSub) {
        log().warn(
          { callId: record.callId, payer },
          "spend.record_without_owner",
        );
        return;
      }
      const row: SpendRow = {
        day: utcDay(record.startedAt),
        payer,
        ownerSub,
        connectionId: record.connectionId ?? UNKNOWN_CONNECTION,
        model: measure.model,
        sessionId: await checkedSession(
          deps.sessions,
          record.agentId,
          record.sessionId,
        ),
        callingAgentId: record.agentId,
        provider: measure.provider,
        unit: measure.unit,
      };
      const amounts = measure.needsReferenceCost
        ? { ...measure.amounts, costMicros: await referenceCost(row) }
        : measure.amounts;
      const awaiting = measure.priceSource === "awaiting";
      const settled = await settle(record.callId, row, amounts, record.final, {
        ...record,
        priceSource: measure.priceSource,
        priceModel: measure.priceModel,
        estimateReasons: measure.estimateReasons,
      });
      if (
        awaiting &&
        record.final &&
        record.connectionId &&
        LISTED_PROVIDERS.includes(measure.provider)
      )
        deps.prices.requestRead(record.connectionId);
      if (settled && awaiting) {
        deps.metrics.awaitingPrice({
          provider: measure.provider,
          model: measure.priceModel,
        });
        log().info(
          {
            callId: record.callId,
            connectionId: row.connectionId,
            provider: measure.provider,
            model: measure.priceModel,
          },
          "spend.call_awaiting_price",
        );
      }
      if (settled && measure.estimateReasons.length > 0)
        logEstimate(record.callId, row, amounts, {
          ...stampsOf(record),
          reasons: measure.estimateReasons,
          referenceCost: measure.needsReferenceCost,
          dialect: record.dialect,
          status: record.status,
          replyBytes: record.replyBytes,
          complete: record.complete,
        });
      if (record.final)
        log().debug(
          {
            callId: record.callId,
            agentId: record.agentId,
            sessionId: record.sessionId,
            harness: record.harness,
            durationMs: record.durationMs,
            modelGroup: record.modelGroup,
            replay: record.replay,
            proxyCostBody: record.proxyCost.body,
          },
          "spend.call_recorded",
        );

      const difference =
        record.final &&
        measure.unit === "usd" &&
        !record.replay &&
        measure.priceSource !== "reply"
          ? proxyCostDifference(amounts.costMicros, record.proxyCost)
          : null;
      if (difference === null) return;
      const labels = {
        provider: measure.provider,
        model: record.modelGroup ?? measure.model,
      };
      deps.metrics.proxyCostCompared(labels);
      if (difference <= PROXY_COST_TOLERANCE) return;
      deps.metrics.proxyCostDiffers(labels);
      log().warn(
        {
          provider: measure.provider,
          model: measure.model,
          modelGroup: record.modelGroup,
          costMicros: amounts.costMicros,
          proxyCost: record.proxyCost.cost,
          proxyCostOriginal: record.proxyCost.original,
          proxyCostDiscount: record.proxyCost.discount,
          proxyCostMargin: record.proxyCost.margin,
          proxyCostBody: record.proxyCost.body,
          uncachedInputTokens: amounts.uncachedInputTokens,
          outputTokens: amounts.outputTokens,
          cacheReadTokens: amounts.cacheReadTokens,
          cacheWrite5mTokens: amounts.cacheWrite5mTokens,
          cacheWrite1hTokens: amounts.cacheWrite1hTokens,
        },
        "spend.proxy_cost_mismatch",
      );
    },

    async settleUnrecordedCalls() {
      const overdue = await deps.calls.overdue(
        new Date(Date.now() - UNRECORDED_AFTER_MS),
        UNRECORDED_BATCH,
      );
      for (const callId of overdue) {
        await settleUnrecorded(callId).catch((err: unknown) =>
          log().error(
            { callId, reason: formatError(err) },
            "spend.unrecorded_call_failed",
          ),
        );
      }
    },

    /**
     * UNIT_BOUNDARY_DESCRIPTION: books to its Session a settled call that
     * was metered before the agent's report of that Session reached the
     * directory, as when the report failed or came after the new Session's
     * wait for it ran out. The call row kept the stamp, so once the
     * directory knows the Session the call and its share of the daily
     * rollup move from no Session to it, and the call's state moves too in
     * case a late record still arrives for it. A stamp the agent never
     * reports stays with no Session and ages out of the window; each pass
     * walks every stamp in the window in key order, so such stamps never
     * crowd out the ones that the directory now knows.
     */
    async bookStampedCalls() {
      const since = new Date(Date.now() - STAMPED_BOOKING_WINDOW_MS);
      let after: { callingAgentId: string; sessionId: string } | null = null;
      for (;;) {
        const stamps = await deps.ledger.unbookedStamps({
          since,
          after,
          limit: STAMPED_BOOKING_BATCH,
        });
        for (const stamp of stamps) await bookStamp(stamp, since);
        if (stamps.length < STAMPED_BOOKING_BATCH) return;
        after = stamps.at(-1) ?? null;
      }
    },
  };
}
