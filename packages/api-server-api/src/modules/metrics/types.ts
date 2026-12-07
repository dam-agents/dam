import type { z } from "zod";
import type { metricsOverviewInputSchema } from "./schemas.js";

export type MetricsQuery = z.infer<typeof metricsOverviewInputSchema>;

export interface TokenSpendByModel {
  model: string;
  calls: number;
  uncountedCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costUsd: number;
  durationMs: number;
}

export interface TokenSpendByProvider {
  provider: string;
  connectionId: string;
  connectionName: string | null;
  calls: number;
  uncountedCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costUsd: number;
}

export interface SessionRuntime {
  sessionId: string;
  agentId: string;
  calls: number;
  totalDurationMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costUsd: number;
  firstAt: string;
  lastAt: string;
}

export interface CallContext {
  at: string;
  requestId: string;
  routerCallId: string;
  agentId: string;
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
  contextTokens: number;
  costUsd: number;
  durationMs: number;
}

export interface MetricsOverview {
  tokenSpendByModel: TokenSpendByModel[];
  tokenSpendByProvider: TokenSpendByProvider[];
  runtimeBySession: SessionRuntime[];
  contextPerCall: CallContext[];
}

export interface MetricsService {
  overview(query: MetricsQuery): Promise<MetricsOverview>;
}
