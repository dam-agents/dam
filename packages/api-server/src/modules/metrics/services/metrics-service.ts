import { TRPCError } from "@trpc/server";
import type { CallContext, MetricsQuery, MetricsService } from "api-server-api";

export interface MetricsWindow {
  hours?: number;
  fromIso?: string;
  toIso?: string;
  sessionId?: string;
}

export interface TelemetryEvent {
  at: string;
  body: string;
  severity: string;
  sessionId: string;
  traceId: string;
  attributes: Record<string, string>;
}

export interface TraceSpan {
  at: string;
  traceId: string;
  spanId: string;
  parentSpanId: string;
  name: string;
  kind: string;
  serviceName: string;
  durationMs: number;
  statusCode: string;
  statusMessage: string;
  attributes: Record<string, string>;
}

export interface MetricsReader {
  modelsRanBy(
    agentIds: readonly string[],
    window: MetricsWindow,
  ): Promise<string[]>;
  contextPerCall(
    agentIds: readonly string[],
    window: MetricsWindow,
    limit: number,
  ): Promise<CallContext[]>;
  telemetryEvents(
    agentIds: readonly string[],
    window: MetricsWindow,
    limit: number,
  ): Promise<TelemetryEvent[]>;
  sessionResolves(
    agentIds: readonly string[],
    window: MetricsWindow,
  ): Promise<boolean>;
  traceSpans(
    agentIds: readonly string[],
    window: MetricsWindow,
    limit: number,
  ): Promise<TraceSpan[]>;
}

function ownedScope(
  ids: readonly string[],
  agentId: string | undefined,
): string[] {
  if (!agentId) return [...ids];
  return ids.includes(agentId) ? [agentId] : [];
}

export function createMetricsService(deps: {
  reader: MetricsReader;
  listOwnedAgentIds: () => Promise<readonly string[]>;
}): MetricsService {
  return {
    async overview(query: MetricsQuery) {
      const ids = ownedScope(await deps.listOwnedAgentIds(), query.agentId);
      if (ids.length === 0) {
        return {
          tokenSpendByModel: [],
          tokenSpendByProvider: [],
          runtimeBySession: [],
          contextPerCall: [],
        };
      }
      const window = { hours: query.sinceHours, sessionId: query.sessionId };
      const contextPerCall = await deps.reader.contextPerCall(
        ids,
        window,
        query.limit,
      );
      return {
        tokenSpendByModel: [],
        tokenSpendByProvider: [],
        runtimeBySession: [],
        contextPerCall,
      };
    },
  };
}

export function createDisabledMetricsService(): MetricsService {
  const fail = async (): Promise<never> => {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Agent metrics backend is not enabled on this deployment.",
    });
  };
  return { overview: fail };
}
