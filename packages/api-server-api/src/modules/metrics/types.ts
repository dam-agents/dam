import type { z } from "zod";
import type { metricsOverviewInputSchema } from "./schemas.js";

export type MetricsQuery = z.infer<typeof metricsOverviewInputSchema>;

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
  contextPerCall: CallContext[];
}

export interface MetricsService {
  overview(query: MetricsQuery): Promise<MetricsOverview>;
}
