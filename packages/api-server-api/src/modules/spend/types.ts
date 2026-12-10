import type { z } from "zod";
import type { SessionCategory } from "../sessions/types.js";
import type {
  spendBreakdownInputSchema,
  spendCallsInputSchema,
  spendCeilingSetInputSchema,
  spendCeilingSourceSchema,
  spendCeilingUserSchema,
  spendDailyInputSchema,
  spendLimitScopeSchema,
  spendLimitStateSchema,
  spendSessionsInputSchema,
  spendSetAccountLimitInputSchema,
  spendSetLimitInputSchema,
  spendSubAgentsInputSchema,
  spendTurnsInputSchema,
  spendStatusInputSchema,
  spendUnitSchema,
} from "./schemas.js";

export type SpendUnit = z.infer<typeof spendUnitSchema>;
export type SpendDailyInput = z.infer<typeof spendDailyInputSchema>;
export type SpendBreakdownInput = z.infer<typeof spendBreakdownInputSchema>;
export type SpendSessionsInput = z.infer<typeof spendSessionsInputSchema>;
export type SpendSubAgentsInput = z.infer<typeof spendSubAgentsInputSchema>;
export type SpendTurnsInput = z.infer<typeof spendTurnsInputSchema>;
export type SpendCallsInput = z.infer<typeof spendCallsInputSchema>;
export type SpendLimitScope = z.infer<typeof spendLimitScopeSchema>;
export type SpendLimitState = z.infer<typeof spendLimitStateSchema>;
export type SpendCeilingSource = z.infer<typeof spendCeilingSourceSchema>;
export type SpendStatusInput = z.infer<typeof spendStatusInputSchema>;
export type SpendSetLimitInput = z.infer<typeof spendSetLimitInputSchema>;
export type SpendSetAccountLimitInput = z.infer<
  typeof spendSetAccountLimitInputSchema
>;
export type SpendCeilingUser = z.infer<typeof spendCeilingUserSchema>;
export type SpendCeilingSetInput = z.infer<typeof spendCeilingSetInputSchema>;

export interface SpendDailyRow extends SpendAwaiting {
  day: string;
  agentId: string;
  unit: SpendUnit;
  costMicros: number;
  calls: number;
  estimatedCalls: number;
  refusedCalls: number;
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
  webSearches: number;
}

export interface SpendLimitView {
  id: string;
  scope: SpendLimitScope;
  unit: SpendUnit;
  amountMicros: number;
  extensions: number;
  effectiveMicros: number;
  spentMicros: number;
  leftMicros: number;
  state: SpendLimitState;
}

export type SpendBindingKind = SpendLimitScope["kind"] | "ceiling";

export interface SpendBindingCandidate {
  kind: SpendBindingKind;
  limitId: string | null;
  leftMicros: number;
}

export interface SpendBinding {
  connectionId: string | null;
  connectionName: string | null;
  unit: SpendUnit;
  leftMicros: number;
  stopsFirst: SpendBindingCandidate;
  others: SpendBindingCandidate[];
}

export interface SpendCeilingView {
  amountMicros: number;
  spentMicros: number;
  state: SpendLimitState;
  source: SpendCeilingSource;
}

export interface SpendTotal extends SpendAwaiting {
  unit: SpendUnit;
  costMicros: number;
  estimatedCalls: number;
}

export interface SpendConnectionTotal extends SpendTotal {
  connectionId: string;
}

export interface SpendStatus {
  day: string;
  resetsAt: string;
  limits: SpendLimitView[];
  ceiling: SpendCeilingView | null;
  spent: SpendTotal[];
  spentByConnection: SpendConnectionTotal[];
  ownerSpentByConnection: SpendConnectionTotal[];
  binding: SpendBinding[];
}

export interface SpendStoppedLimit {
  kind: SpendBindingKind;
  limitId: string | null;
  connectionId: string | null;
  connectionName: string | null;
  unit: SpendUnit;
  amountMicros: number;
  leftMicros: number;
}

export interface SpendStoppedAgent {
  agentId: string;
  sessionIds: string[];
  limit: SpendStoppedLimit;
}

export interface SpendStopped {
  resetsAt: string;
  agents: SpendStoppedAgent[];
}

export interface SpendAmount {
  unit: SpendUnit;
  costMicros: number;
}

export interface SpendAwaiting {
  awaitingCalls: number;
}

export interface SpendCounts {
  calls: number;
  estimatedCalls: number;
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
  webSearches: number;
}

interface SpendAgentRow extends SpendAwaiting {
  agentId: string;
  agentName: string | null;
  calls: number;
}

export interface SpendBreakdown {
  from: string;
  to: string;
  window?: SpendReadWindow;
  totals: (SpendAmount & SpendCounts & SpendAwaiting)[];
  byDay: (SpendAmount & { day: string })[];
  byAgent: (SpendAmount & SpendAgentRow)[];
  byModel: (SpendAmount & SpendCounts & SpendAwaiting & { model: string })[];
  byConnection: (SpendAmount &
    SpendCounts &
    SpendAwaiting & {
      connectionId: string;
      providerTemplate: string;
      connectionName: string | null;
    })[];
  modelTimeMs: number;
  bySessionType: (SpendAmount &
    SpendAwaiting & {
      category: SessionCategory | "subagents" | "none";
    })[];
  byCallingAgent: (SpendAmount &
    SpendAgentRow & { agentTask: string | null })[];
  otherSubAgents: {
    count: number;
    amounts: (SpendAmount & SpendAwaiting & { calls: number })[];
  };
}

export interface SpendSubAgents {
  count: number;
  rows: SpendBreakdown["byCallingAgent"];
}

export interface SpendSessionRow {
  sessionId: string;
  amounts: SpendAmount[];
  subAgentAmounts: SpendAmount[];
  calls: number;
  durationMs: number;
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
  firstDay: string;
  lastDay: string;
  firstAt?: string;
  lastAt?: string;
}

export interface SpendSessions {
  rows: SpendSessionRow[];
  truncated: boolean;
  window?: SpendReadWindow;
}

export interface AgentSpendQuery {
  agentId: string;
  from: string;
  to: string;
  at?: { fromAt: string; toAt: string };
  sessionId?: string;
  sessionLimit?: number;
  subAgentLimit?: number;
}

export interface SubAgentSpendRow {
  agentId: string;
  models: string[];
  amounts: SpendAmount[];
  calls: number;
  durationMs: number;
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
  firstDay: string;
  lastDay: string;
}

export interface AgentSpend {
  measuredSince: string;
  scope: "payer" | "caller";
  totals: (SpendAmount & SpendCounts)[];
  byModel: (SpendAmount & SpendCounts & { model: string })[];
  modelTimeMs: number;
  sessionCount: number;
  sessions?: SpendSessions;
  subAgents?: { rows: SubAgentSpendRow[]; truncated: boolean };
  window?: SpendReadWindow;
}

export interface SpendTurns {
  windows: {
    from: string;
    to: string;
    amounts: SpendAmount[];
    calls: number;
  }[];
}

export interface SpendMetering {
  startedAt: string;
  startDay: string;
}

export interface SpendReadWindow {
  granularity: "hour" | "day";
  fromAt: string;
  toAt: string;
}

export interface SpendCallCost extends SpendAmount {
  routerCallId: string;
  estimated: boolean;
}

export interface SpendCalls {
  calls: SpendCallCost[];
}

export interface SpendService {
  daily(input: SpendDailyInput): Promise<SpendDailyRow[]>;
  breakdown(input: SpendBreakdownInput): Promise<SpendBreakdown>;
  sessions(input: SpendSessionsInput): Promise<SpendSessions>;
  subAgents(input: SpendSubAgentsInput): Promise<SpendSubAgents>;
  turns(input: SpendTurnsInput): Promise<SpendTurns>;
  calls(input: SpendCallsInput): Promise<SpendCalls>;
  metering(): Promise<SpendMetering>;
  status(input: SpendStatusInput): Promise<SpendStatus>;
  stopped(): Promise<SpendStopped>;
  setLimit(input: SpendSetLimitInput): Promise<void>;
  setAccountLimit(input: SpendSetAccountLimitInput): Promise<void>;
}

export interface SpendCeilingEntry {
  ownerSub: string;
  email: string | null;
  amountMicros: number;
  setBySub: string;
  setByEmail: string | null;
  updatedAt: string;
}

export interface SpendCeilingList {
  defaultMicros: number | null;
  ceilings: SpendCeilingEntry[];
}

export interface SpendCeilingsService {
  list(): Promise<SpendCeilingList>;
  set(input: SpendCeilingSetInput): Promise<SpendCeilingEntry | null>;
}
