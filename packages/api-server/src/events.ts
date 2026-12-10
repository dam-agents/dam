import type {
  ApprovalVerdict,
  ChannelType,
  EntryPointChoice,
  FirstResultKind,
  GettingStartedTask,
  OwnerRoute,
  ProviderOutageReason,
  SpendLimitScope,
  SpendUnit,
} from "api-server-api";
import type { AvatarCharacter } from "api-server-api/avatar/svg";
import { Subject, type Observable } from "rxjs";
import { filter } from "rxjs/operators";

export type TurnOutcome = "success" | "failure";

export type ApprovalResolution = ApprovalVerdict | "expired" | "superseded";

export enum EventType {
  UserAuthenticated = "UserAuthenticated",
  AgentCreated = "AgentCreated",
  AgentUpdated = "AgentUpdated",
  AgentDeleted = "AgentDeleted",
  AgentEditorsChanged = "AgentEditorsChanged",
  AgentRestarted = "AgentRestarted",
  AgentWoken = "AgentWoken",
  SlackConnected = "SlackConnected",
  SlackDisconnected = "SlackDisconnected",
  TelegramChatBound = "TelegramChatBound",
  TelegramChatUnbound = "TelegramChatUnbound",
  ChannelTurnRelayed = "ChannelTurnRelayed",
  ChannelMessageSent = "ChannelMessageSent",
  SessionTurnRelayed = "SessionTurnRelayed",
  AgentRelayAttached = "AgentRelayAttached",
  ScheduleFired = "ScheduleFired",
  ConnectionCreated = "ConnectionCreated",
  ConnectionRemoved = "ConnectionRemoved",
  ConnectionCredentialChanged = "ConnectionCredentialChanged",
  FilesImported = "FilesImported",
  ContributionApplyFailed = "ContributionApplyFailed",
  ContributionRecovered = "ContributionRecovered",
  ContributionApplyGaveUp = "ContributionApplyGaveUp",
  RuntimeHelloReceived = "RuntimeHelloReceived",
  WorkspaceMutationSettled = "WorkspaceMutationSettled",
  ContributionGapChanged = "ContributionGapChanged",
  ApprovalRequested = "ApprovalRequested",
  ApprovalResolved = "ApprovalResolved",
  ApprovalRouteRaised = "ApprovalRouteRaised",
  ApprovalWaitChanged = "ApprovalWaitChanged",
  OwnerQuestionAsked = "OwnerQuestionAsked",
  OwnerQuestionClosed = "OwnerQuestionClosed",
  SpendLimitsChanged = "SpendLimitsChanged",
  SpendWorkStopped = "SpendWorkStopped",
  GatewayCallEnded = "GatewayCallEnded",
  ProviderStatusEvaluated = "ProviderStatusEvaluated",
  ScheduleCreated = "ScheduleCreated",
  ScheduleUpdated = "ScheduleUpdated",
  ScheduleDeleted = "ScheduleDeleted",
  SchedulePrecheckReported = "SchedulePrecheckReported",
  HarnessConfigChanged = "HarnessConfigChanged",
  AttentionChanged = "AttentionChanged",
  ArtifactCreated = "ArtifactCreated",
  ArtifactUpdated = "ArtifactUpdated",
  ArtifactDeleted = "ArtifactDeleted",
  ArtifactFolderChanged = "ArtifactFolderChanged",
  ArtifactPublished = "ArtifactPublished",
  ArtifactShared = "ArtifactShared",
  ArtifactViewed = "ArtifactViewed",
  AgentSkillChanged = "AgentSkillChanged",
  SkillPublished = "SkillPublished",
  SkillSetSaved = "SkillSetSaved",
  SkillSetDeleted = "SkillSetDeleted",
  SkillSourceChanged = "SkillSourceChanged",
  StarterKitApplied = "StarterKitApplied",
  InvocationSpawned = "InvocationSpawned",
  FeatureFlagChanged = "FeatureFlagChanged",
  ApiKeyChanged = "ApiKeyChanged",
  EntryPointChosen = "EntryPointChosen",
  KbSharePublished = "KbSharePublished",
  KbSharePublishFailed = "KbSharePublishFailed",
  StarterKitOnboarded = "StarterKitOnboarded",
  IdentityLinked = "IdentityLinked",
  AgentOutOfMemory = "AgentOutOfMemory",
  AgentResourceRemoved = "AgentResourceRemoved",
  AvatarUnlocked = "AvatarUnlocked",
  GettingStartedReset = "GettingStartedReset",
  AssistantUsed = "AssistantUsed",
  AssistantFirstResultRecorded = "assistant.first_result_recorded",
  CostReviewStarted = "CostReviewStarted",
  CostReviewDismissed = "CostReviewDismissed",
}

export type UserAuthenticated = {
  type: EventType.UserAuthenticated;
  userSub: string;
  surface: string;
  isCore: boolean;
};

export type AgentCreated = {
  type: EventType.AgentCreated;
  agentId: string;
  ownerSub: string;
  character: AvatarCharacter;
};

export type AgentUpdated = {
  type: EventType.AgentUpdated;
  agentId: string;
  ownerSub?: string;
};

export type AgentDeleted = {
  type: EventType.AgentDeleted;
  agentId: string;
  ownerSub?: string;
};

export type AgentEditorsChanged = {
  type: EventType.AgentEditorsChanged;
  agentId: string;
  ownerSub?: string;
  emails: string[];
};

export type AgentRestarted = {
  type: EventType.AgentRestarted;
  agentId: string;
};

export type AgentWoken = {
  type: EventType.AgentWoken;
  agentId: string;
};

export type SlackConnected = {
  type: EventType.SlackConnected;
  agentId: string;
  slackChannelId: string;
  ownerSub: string | null;
};

export type SlackDisconnected = {
  type: EventType.SlackDisconnected;
  agentId: string;
  slackChannelId?: string;
  ownerSub?: string | null;
};

export type TelegramChatBound = {
  type: EventType.TelegramChatBound;
  agentId: string;
  ownerSub: string;
};

export type TelegramChatUnbound = {
  type: EventType.TelegramChatUnbound;
  agentId: string;
  ownerSub: string;
};

export const PROVIDER_UNAVAILABLE_TURN_REASON = "provider-unavailable";

export type ChannelTurnRelayed = {
  type: EventType.ChannelTurnRelayed;
  channel: "slack" | "telegram";
  agentId: string;
  actorSub: string | null;
  externalActorId?: string;
  outcome: TurnOutcome;
  reason?: string;
  templateId?: string;
  ambient?: true;
};

export type ChannelMessageSent = {
  type: EventType.ChannelMessageSent;
  channel: ChannelType;
  agentId: string;
  ownerSub: string;
  action: "post" | "reply";
  outcome: TurnOutcome;
  hasAttachment: boolean;
};

export type ScheduleFired = {
  type: EventType.ScheduleFired;
  scheduleId: string;
  agentId: string;
  ownerSub: string;
  mode: "fresh" | "continuous";
  outcome: TurnOutcome;
  harness?: string;
};

export type ConnectionKind = "oauth_app" | "mcp";

export type ConnectionCreated = {
  type: EventType.ConnectionCreated;
  actorSub: string;
  connectionKey: string;
  templateId: string;
  kind: ConnectionKind;
};

export type ConnectionRemoved = {
  type: EventType.ConnectionRemoved;
  actorSub: string;
  connectionKey: string;
  templateId: string;
  kind: ConnectionKind;
};

export type ConnectionCredentialChanged = {
  type: EventType.ConnectionCredentialChanged;
  connectionKey: string;
  templateId: string;
};

export type FilesImported = {
  type: EventType.FilesImported;
  actorSub: string;
  agentId: string;
  surface: string;
  outcome: TurnOutcome;
  bytes: number;
};

export type ContributionApplyFailed = {
  type: EventType.ContributionApplyFailed;
  agentId: string;
  kind: string;
  message: string;
};

export type ContributionRecovered = {
  type: EventType.ContributionRecovered;
  agentId: string;
  kind: string;
};

export type ContributionApplyGaveUp = {
  type: EventType.ContributionApplyGaveUp;
  agentId: string;
  kind: string;
  message: string;
};

export type RuntimeHelloReceived = {
  type: EventType.RuntimeHelloReceived;
  agentId: string;
  ownerSub: string;
};

export type WorkspaceMutationSettled = {
  type: EventType.WorkspaceMutationSettled;
  agentId: string;
  ownerSub: string;
};

export type ContributionGapChanged = {
  type: EventType.ContributionGapChanged;
  agentId: string;
  ownerSub: string;
};

export type ApprovalRequested = {
  type: EventType.ApprovalRequested;
  approvalId: string;
  agentId: string;
  ownerSub: string;
  // UNIT_BOUNDARY_DESCRIPTION: the parent a scoped child's prompt surfaces on, when the request came from such a child.
  forAgentId?: string;
  ownerRoute?: OwnerRoute;
};

// UNIT_BOUNDARY_DESCRIPTION: a waiting request got a higher route and a new expiry: a request of an addressed Slack turn joined it, which moved it to the `turn` route, or a harness prompt that a viewer's client recorded with no route got the route that the runtime's report or the Slack relay named.
export type ApprovalRouteRaised = {
  type: EventType.ApprovalRouteRaised;
  approvalId: string;
  agentId: string;
  ownerSub: string;
  ownerRoute: OwnerRoute;
};

// UNIT_BOUNDARY_DESCRIPTION: a sub-agent's run ended on a question for its owner, which waits for an answer until its deadline.
export type OwnerQuestionAsked = {
  type: EventType.OwnerQuestionAsked;
  runId: string;
  invocationId: string;
  ownerSub: string;
};

// UNIT_BOUNDARY_DESCRIPTION: a sub-agent's question stopped waiting: its owner answered it (`owner`), its deadline gave it the sub-agent's default (`default`), or the sub-agent was stopped (`stopped`).
export type OwnerQuestionClosed = {
  type: EventType.OwnerQuestionClosed;
  runId: string;
  invocationId: string;
  ownerSub: string;
  closedBy: "owner" | "default" | "stopped";
};

// UNIT_BOUNDARY_DESCRIPTION: whether any held request still waits for a routed approval's answer. `waiting: false` comes when the last wait ended without a verdict (its client went away, or a "Don't wait" release); `waiting: true` when a request waits on it again. A verdict or an expiry sends `ApprovalResolved` instead.
export type ApprovalWaitChanged = {
  type: EventType.ApprovalWaitChanged;
  approvalId: string;
  agentId: string;
  ownerSub: string;
  ownerRoute: OwnerRoute;
  waiting: boolean;
};

export type ApprovalResolved = {
  type: EventType.ApprovalResolved;
  approvalId: string;
  agentId: string;
  ownerSub: string;
  resolution: ApprovalResolution;
  forAgentId?: string;
  ownerRoute?: OwnerRoute;
};

export type SpendLimitsChanged = {
  type: EventType.SpendLimitsChanged;
  ownerSub: string;
};

export type SpendStopLevel =
  | { kind: "ceiling"; amountMicros: number }
  | {
      kind: "limit";
      limitId: string;
      scope: SpendLimitScope;
      unit: SpendUnit;
      amountMicros: number;
      extensions: number;
    };

export type SpendStoppedWork =
  | { kind: "schedule" }
  | { kind: "ambient"; channel: "slack" | "telegram" }
  | { kind: "mention"; channel: "slack" | "telegram" }
  | { kind: "call"; agentId: string; sessionId: string | null };

export type SpendWorkStopped = {
  type: EventType.SpendWorkStopped;
  ownerSub: string;
  payer: string;
  day: string;
  level: SpendStopLevel;
  near: readonly {
    level: SpendStopLevel;
    spentMicros: number;
    effectiveMicros: number;
  }[];
  work: SpendStoppedWork;
};

export type GatewayCallEnded = {
  type: EventType.GatewayCallEnded;
  payer: string;
  providers: readonly string[];
  status: number | null;
  refusedByGate: boolean;
  endedAt: Date;
  callingAgentId: string;
  sessionId: string | null;
};

export type ProviderStatusEvaluated = {
  type: EventType.ProviderStatusEvaluated;
  checkedAt: Date;
  outages: readonly {
    templateId: string;
    reason: ProviderOutageReason;
    since: Date;
    statusPageUrl: string | null;
  }[];
  damSide: { since: Date } | null;
  answering: readonly string[];
  cleared: readonly string[];
};

export type ScheduleCreated = {
  type: EventType.ScheduleCreated;
  scheduleId: string;
  agentId: string;
  ownerSub: string;
};

export type ScheduleUpdated = {
  type: EventType.ScheduleUpdated;
  scheduleId: string;
  agentId: string;
  ownerSub: string;
};

export type SchedulePrecheckReported = {
  type: EventType.SchedulePrecheckReported;
  scheduleId: string;
  agentId: string;
  ownerSub: string;
};

export type ScheduleDeleted = {
  type: EventType.ScheduleDeleted;
  scheduleId: string;
  agentId: string;
  ownerSub: string;
};

export type HarnessConfigChanged = {
  type: EventType.HarnessConfigChanged;
  agentId: string;
  ownerSub: string;
  actorSub?: string;
  surface?: string;
};

export type ArtifactCreated = {
  type: EventType.ArtifactCreated;
  artifactId: string;
  ownerSub: string;
  agentId?: string;
};

export type ArtifactUpdated = {
  type: EventType.ArtifactUpdated;
  artifactId: string;
  ownerSub: string;
  agentId?: string;
};

export type ArtifactDeleted = {
  type: EventType.ArtifactDeleted;
  artifactId: string;
  ownerSub: string;
  agentId?: string;
  actorSub?: string;
  surface?: string;
};

export type ArtifactFolderChanged = {
  type: EventType.ArtifactFolderChanged;
  folderId: string;
  ownerSub: string;
};

export type AttentionChanged = {
  type: EventType.AttentionChanged;
  ownerSub: string;
  agentId: string;
};

export type SessionTurnRelayed = {
  type: EventType.SessionTurnRelayed;
  agentId: string;
  actorSub: string;
  surface: string;
  harness?: string;
};

export type AgentRelayAttached = {
  type: EventType.AgentRelayAttached;
  agentId: string;
  actorSub: string;
  surface: string;
  relay: string;
};

export type ArtifactPublished = {
  type: EventType.ArtifactPublished;
  actorSub: string;
  artifactId: string;
  agentId: string | null;
  kind: string;
  visibility: string;
  surface: string;
};

export type ArtifactShared = {
  type: EventType.ArtifactShared;
  actorSub: string;
  artifactId: string;
  visibility: string;
  surface: string;
};

export type ArtifactViewed = {
  type: EventType.ArtifactViewed;
  artifactId: string;
  ownerSub: string;
};

export type SkillOrigin = "source" | "local";

export type SkillChangeAction = "installed" | "uninstalled";

export type AgentSkillChanged = {
  type: EventType.AgentSkillChanged;
  action: SkillChangeAction;
  agentId: string;
  actorSub: string;
  surface: string;
  origin: SkillOrigin;
  name: string;
  source?: string;
};

export type SkillPublished = {
  type: EventType.SkillPublished;
  agentId: string;
  actorSub: string;
  surface: string;
  name: string;
};

export type SkillSetSaved = {
  type: EventType.SkillSetSaved;
  actorSub: string;
  surface: string;
  skillCount: number;
};

export type SkillSetDeleted = {
  type: EventType.SkillSetDeleted;
  actorSub: string;
  surface: string;
};

export type SkillSourceChanged = {
  type: EventType.SkillSourceChanged;
  action: "added" | "removed";
  actorSub: string;
  surface: string;
  source: string;
  hasPath: boolean;
};

export type StarterKitApplied = {
  type: EventType.StarterKitApplied;
  agentId: string;
  actorSub: string;
  surface: string;
  catalog: string;
  kitId: string;
  version: string;
};

export type InvocationSpawned = {
  type: EventType.InvocationSpawned;
  targetAgentId: string;
  driverAgentId: string;
  ownerSub: string;
};

export type FeatureFlagChanged = {
  type: EventType.FeatureFlagChanged;
  actorSub: string;
  surface: string;
  feature: string;
  enabled: boolean;
};

export type ApiKeyChanged = {
  type: EventType.ApiKeyChanged;
  action: "created" | "revoked";
  actorSub: string;
  surface: string;
};

export type EntryPointChosen = {
  type: EventType.EntryPointChosen;
  actorSub: string;
  choice: EntryPointChoice;
  restricted?: boolean;
};

export type KbSharePublished = {
  type: EventType.KbSharePublished;
  agentId: string;
  ownerSub: string;
};

export type KbSharePublishFailed = {
  type: EventType.KbSharePublishFailed;
  agentId: string;
  ownerSub: string;
  reason: string;
};

export type StarterKitOnboarded = {
  type: EventType.StarterKitOnboarded;
  agentId: string;
  ownerSub: string;
  starterKit: string;
};

export type IdentityLinked = {
  type: EventType.IdentityLinked;
  provider: string;
  externalUserId: string;
  keycloakSub: string;
};

export type AgentOutOfMemory = {
  type: EventType.AgentOutOfMemory;
  agentId: string;
  ownerSub: string;
  restarts: number;
  cpu?: string;
  memory?: string;
};

export type CostReviewStarted = {
  type: EventType.CostReviewStarted;
  agentId: string;
  ownerSub: string;
};

export type CostReviewDismissed = {
  type: EventType.CostReviewDismissed;
  agentId: string;
  ownerSub: string;
};

export type AgentResourceRemoved = {
  type: EventType.AgentResourceRemoved;
  agentId: string;
  ownerSub: string;
  name: string;
};

export type AvatarUnlocked = {
  type: EventType.AvatarUnlocked;
  ownerSub: string;
  task: GettingStartedTask;
  character: AvatarCharacter;
};

export type GettingStartedReset = {
  type: EventType.GettingStartedReset;
  ownerSub: string;
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: the person's onboarding reached its first result, as
 * the assistant reported it over its own Connection — a schedule set, an artifact
 * made, a saved knowledge base. This is the seam for anything that should carry
 * that news somewhere else, and its name and payload are the agreed shape of that
 * seam; `owner` is the person, because this event is that seam's rather than the
 * bus's own, whose other events call the same field `ownerSub`.
 */
export type AssistantFirstResultRecorded = {
  type: EventType.AssistantFirstResultRecorded;
  owner: string;
  kind: FirstResultKind;
  ref: string | null;
  /* UNIT_BOUNDARY_DESCRIPTION: the onboarding epoch the result completed in, so a consumer can tell two onboardings' first results apart, and dedupe on it. */
  epoch: number;
};

/** UNIT_BOUNDARY_DESCRIPTION: the assistant was used for the first time since the person's onboarding reset, which takes the greeting and the first landing away in every tab that has the owner signed in. */
export type AssistantUsed = {
  type: EventType.AssistantUsed;
  agentId: string;
  ownerSub: string;
};

export type DomainEvent =
  | UserAuthenticated
  | AgentCreated
  | AgentUpdated
  | AgentDeleted
  | AgentEditorsChanged
  | AgentRestarted
  | AgentWoken
  | SlackConnected
  | SlackDisconnected
  | TelegramChatBound
  | TelegramChatUnbound
  | ChannelTurnRelayed
  | ChannelMessageSent
  | ScheduleFired
  | SchedulePrecheckReported
  | ConnectionCreated
  | ConnectionRemoved
  | ConnectionCredentialChanged
  | FilesImported
  | ContributionApplyFailed
  | ContributionRecovered
  | ContributionApplyGaveUp
  | RuntimeHelloReceived
  | WorkspaceMutationSettled
  | ContributionGapChanged
  | ApprovalRequested
  | ApprovalResolved
  | ApprovalRouteRaised
  | ApprovalWaitChanged
  | OwnerQuestionAsked
  | OwnerQuestionClosed
  | SpendLimitsChanged
  | SpendWorkStopped
  | GatewayCallEnded
  | ProviderStatusEvaluated
  | ScheduleCreated
  | ScheduleUpdated
  | ScheduleDeleted
  | HarnessConfigChanged
  | ArtifactCreated
  | ArtifactUpdated
  | ArtifactDeleted
  | ArtifactFolderChanged
  | AttentionChanged
  | SessionTurnRelayed
  | AgentRelayAttached
  | ArtifactPublished
  | ArtifactShared
  | ArtifactViewed
  | AgentSkillChanged
  | SkillPublished
  | SkillSetSaved
  | SkillSetDeleted
  | SkillSourceChanged
  | StarterKitApplied
  | InvocationSpawned
  | FeatureFlagChanged
  | ApiKeyChanged
  | EntryPointChosen
  | KbSharePublished
  | KbSharePublishFailed
  | StarterKitOnboarded
  | IdentityLinked
  | AgentOutOfMemory
  | AgentResourceRemoved
  | AvatarUnlocked
  | GettingStartedReset
  | AssistantUsed
  | AssistantFirstResultRecorded
  | CostReviewStarted
  | CostReviewDismissed;

const bus$ = new Subject<DomainEvent>();

export function emit(event: DomainEvent): void {
  bus$.next(event);
}

export function events$(): Observable<DomainEvent> {
  return bus$.asObservable();
}

export function ofType<T extends DomainEvent>(type: T["type"]) {
  return (source: Observable<DomainEvent>): Observable<T> =>
    source.pipe(filter((e): e is T => e.type === type));
}
