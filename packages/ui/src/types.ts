import type { Sender } from "agent-runtime-api";
import type {
  AgentAccess,
  PromptBlock,
  ProviderPresetType,
} from "api-server-api";
import type {
  AgentKind,
  ChannelConfig,
  EnvVar,
  SlackChannel,
  TemplateHarness,
} from "api-server-api";

export type Role = "user" | "assistant";

export type ToolContent =
  | { type: "content"; text: string }
  | { type: "terminal"; text: string }
  | { type: "diff"; path: string; oldText: string | null; newText: string };

export interface ToolChip {
  kind: "tool";
  toolCallId?: string;
  title: string;
  status: string;
  content?: ToolContent[];
  toolKind?: string;
  description?: string;
}

interface TextPart {
  kind: "text";
  text: string;
  messageId?: string;
}

interface ThoughtPart {
  kind: "thought";
  text: string;
  messageId?: string;
}

interface HistoryPart {
  kind: "history";
  text: string;
}

interface ImagePart {
  kind: "image";
  data: string;
  mimeType: string;
  name?: string;
}

interface FilePart {
  kind: "file";
  name: string;
  mimeType: string;
  data?: string;
  size?: number;
}

interface StagedFilePart {
  kind: "file";
  name: string;
  mimeType: string;
  file: File;
  size: number;
}

export type Attachment = ImagePart | StagedFilePart;

export interface RetryPayload {
  text: string;
  attachments?: Attachment[];
  blocks?: PromptBlock[];
}

export interface VerdictPart {
  kind: "verdict";
  toolCallId?: string;
  label: string;
  subject: string;
  allowed: boolean;
  by?: Sender;
}

export type MessagePart =
  | TextPart
  | ThoughtPart
  | HistoryPart
  | ImagePart
  | FilePart
  | ToolChip
  | VerdictPart;

export interface Message {
  id: string;
  role: Role;
  parts: MessagePart[];
  streaming: boolean;
  queued?: boolean;
  sentHere?: boolean;
  steered?: boolean;
  lastMessageId?: string;
  promptId?: string;
  unconfirmed?: "sending" | "waking";
  retryWith?: RetryPayload;
  notice?: boolean;
  loadOlderBefore?: string;
  at?: string;
  telemetryPromptId?: string;
  model?: string;
  stopped?: boolean;
  stoppedAtOutputLimit?: boolean;
  chatFormFix?: number;
  turnId?: string;
  error?: {
    message: string;
    retryWith?: RetryPayload;
  };
}

export type { SessionView } from "api-server-api";

export interface TemplateView {
  id: string;
  name: string;
  aliases?: string[];
  image: string;
  description?: string;
  category: "harness";
  harness?: TemplateHarness;
  providers?: ProviderPresetType[];
  tags?: string[];
  docsUrl?: string;
  releaseNotesUrl?: string;
  experimental: boolean;
}

export interface OnboardingStep {
  id: string;
  label: string;
  done: boolean;
}

export type AgentState =
  | "starting"
  | "preparing_workspace"
  | "running"
  | "hibernating"
  | "hibernated"
  | "over_budget"
  | "error";

export interface AgentView {
  id: string;
  name: string;
  createdAt?: string;
  templateId: string | null;
  templateUpdate: {
    fromImage: string;
    toImage: string;
    startFailed?: boolean;
  } | null;
  features: { liveUpdates: boolean | null };
  image: string;
  harness?: string;
  description?: string;
  avatar: string | null;
  env?: EnvVar[];
  requireConnectionAddress: boolean;
  whisper: boolean;
  webSearchControl: boolean;
  restricted: boolean;
  grantedSecretIds: string[];
  grantedConnectionIds: string[];
  state: AgentState;
  error?: string;
  stopRequested: boolean;
  disabled: boolean;
  disabledAt?: string;
  disabledBy?: string;
  overBudget: boolean;
  overBudgetMessage?: string;
  startWaitMessage?: string;
  podTerminationReason?: string;
  podTerminationCode?: string;
  notReadyMessage?: string;
  startFailure?: { reason: string; message: string };
  podRestarts: number;
  podRestartReason?: string;
  gatewayFailure?: string;
  contributionFailures: { kind: string; message: string }[];
  unsupportedContributionKinds: string[];
  workspaceFailures: {
    kind: string;
    error: string;
    settled: boolean;
    attempts: number;
    maxAttempts: number;
  }[];
  channels: (SlackChannel &
    Pick<
      ChannelConfig,
      | "profileId"
      | "pair"
      | "platformSubagentProfileId"
      | "platformSubagentSettings"
      | "createdAt"
    >)[];
  kbTemplateId: string | null;
  starterKit: string | null;
  starterKitOnboarded: string | null;
  onboardingSteps?: OnboardingStep[];
  spawnedBy: string | null;
  environmentOf: string | null;
  /** UNIT_BOUNDARY_DESCRIPTION: the stored parent of a sub-agent, sent with each Agent the list returns; null for an Agent that is no sub-agent. One Agent read alone carries none. */
  parentId?: string | null;
  kind?: AgentKind;
  access: AgentAccess;
}

interface QuietWindowView {
  startTime: string;
  endTime: string;
  enabled: boolean;
}

export interface Schedule {
  id: string;
  name: string;
  agentId: string;
  type: "cron" | "rrule" | "once";
  cron: string | null;
  rrule: string | null;
  at: string | null;
  inSession: "fresh" | "continue" | "report" | null;
  harness: string | null;
  model: string | null;
  settings: Record<string, string> | null;
  /* UNIT_BOUNDARY_DESCRIPTION: the profile a schedule runs on (D92); null is a
   * schedule that carries its own harness, model and settings. */
  profile: string | null;
  profileIssue?: string | null;
  /* UNIT_BOUNDARY_DESCRIPTION: the subagent slot, as a chat default keeps it: a profile, values of its own, or neither, which lets the agent pick. */
  platformSubagentProfile?: string | null;
  platformSubagentSettings?: Record<string, string> | null;
  migrationNote: string | null;
  sessionTitle: string | null;
  timezone: string | null;
  quietHours: QuietWindowView[];
  task: string | null;
  precheck: string | null;
  enabled: boolean;
  sessionMode?: "continuous" | "fresh";
  createdBy: "user" | "agent";
  status: {
    lastRun?: string;
    nextRun?: string;
    lastResult?: string;
    stopReason?: string;
    lastDeclinedAt?: string;
    declinedCount?: number;
    lastPrecheckError?: string;
    precheckFailedCount?: number;
  } | null;
}

export type {
  BedrockPins,
  BobModelPins,
  EgressPreset,
  EnvVar,
  ProviderPresetType,
} from "api-server-api";
export {
  BEDROCK_REGION_PATTERN,
  BEDROCK_TEMPLATE_ID,
  BOB_CHAT_MODES,
  isValidEnvName,
  PROVIDERS,
} from "api-server-api";
