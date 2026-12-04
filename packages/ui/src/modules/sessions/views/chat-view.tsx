import { Add, ArrowDown, Renew, TrashCan, Warning } from "@carbon/icons-react";
import {
  assistantIdeas,
  type DefaultKind,
  SessionMode,
  type SessionPair,
  SessionType,
  TELEMETRY_MAX_SINCE_HOURS,
} from "api-server-api";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { getBrand } from "@/brand";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Spinner } from "@/components/ui/spinner";

import { useNow } from "../../../hooks/use-now.js";
import { isMobile } from "../../../lib/breakpoints.js";
import { queryClient } from "../../../query-client.js";
import { useStore } from "../../../store.js";
import type { AgentView, Attachment, Message } from "../../../types.js";
import { useChatFormPreferences } from "../../a2ui/api/queries.js";
import { A2uiActionProvider } from "../../a2ui/contexts/a2ui-action-context.js";
import { A2uiConversationProvider } from "../../a2ui/contexts/a2ui-conversation-context.js";
import { useA2uiAutoReplies } from "../../a2ui/hooks/use-a2ui-auto-replies.js";
import { useA2uiConversation } from "../../a2ui/hooks/use-a2ui-conversation.js";
import { composerLocked } from "../../a2ui/lib/composer-lock.js";
import {
  conversationEmpty,
  isQueuedSend,
  rewritePointsOf,
} from "../../acp/session-projection.js";
import {
  useHarnessConfigCurrent,
  useHarnessConfigStatus,
} from "../../agents/api/harness-config.js";
import {
  useAgent,
  useIsAgentInaccessible,
  useIsAgentOperable,
} from "../../agents/api/queries.js";
import { AgentDisabledNotice } from "../../agents/components/agent-disabled-notice.js";
import { AgentInaccessibleOverlay } from "../../agents/components/agent-inaccessible-overlay.js";
import { AgentReconnectingNotice } from "../../agents/components/agent-reconnecting-notice.js";
import {
  AgentStartNotice,
  hasStartNotice,
} from "../../agents/components/agent-start-notice.js";
import {
  AgentUnavailableOverlay,
  takesOverChat,
} from "../../agents/components/agent-unavailable-overlay.js";
import {
  AgentAvatar,
  avatarMood,
} from "../../agents/components/avatar/agent-avatar.js";
import {
  agentFailures,
  ContributionFailuresBadge,
} from "../../agents/components/contribution-failures-badge.js";
import { ContributionGapNotice } from "../../agents/components/contribution-gap-notice.js";
import { DefaultModelNotice } from "../../agents/components/default-model-notice.js";
import { GatewayFailureBadge } from "../../agents/components/gateway-failure-badge.js";
import { RuntimeOutdatedNotice } from "../../agents/components/runtime-outdated-notice.js";
import { UnsupportedContributionsBadge } from "../../agents/components/unsupported-contributions-badge.js";
import { WorkspaceFailureNotice } from "../../agents/components/workspace-failure-notice.js";
import { useAgentReachability } from "../../agents/hooks/use-agent-reachability.js";
import { useAutoWakeOnOpen } from "../../agents/hooks/use-auto-wake-on-open.js";
import { useHarnessConfigWatch } from "../../agents/hooks/use-harness-config-watch.js";
import { usePublicAgentFallback } from "../../agents/hooks/use-public-agent-fallback.js";
import { useSlowStartIds } from "../../agents/hooks/use-slow-start.js";
import { isOwnAgent } from "../../agents/lib/agent-editors.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import { resolveAgentDisplay } from "../../agents/utils/agent-resolver.js";
import { DockedArtifactPanel } from "../../artifacts/components/docked-artifact-panel.js";
import {
  AssistantGreeting,
  TrySomethingNew,
} from "../../assistants/components/assistant-greeting.js";
import { AssistantUnlockCelebration } from "../../assistants/components/assistant-unlock-celebration.js";
import {
  useAssistantChat,
  useAssistantGreeting,
} from "../../assistants/hooks/use-assistant-greeting.js";
import { ideasNotStarted } from "../../assistants/lib/greeting.js";
import { DockedBrowserPanel } from "../../browser/components/docked-browser-panel.js";
import { useOpenBrowser } from "../../browser/hooks/use-auto-open-browser.js";
import { DockedChangesPanel } from "../../changes/components/docked-changes-panel.js";
import { SessionPullRequests } from "../../changes/components/session-pull-requests.js";
import { useChangesAvailable } from "../../changes/hooks/use-changes-available.js";
import { useToggleChanges } from "../../changes/hooks/use-toggle-changes.js";
import { useInstallCapabilities } from "../../features/api/queries.js";
import { DockedFilePanel } from "../../files/components/docked-file-panel.js";
import { HomeVolumeBar } from "../../files/components/home-volume-bar.js";
import { ImportInProgressBadge } from "../../files/components/import-in-progress-badge.js";
import { useFileTree } from "../../files/hooks/use-file-tree.js";
import { useContinuedFrom } from "../../invocations/api/queries.js";
import {
  DelegationOwnersProvider,
  useDelegationOwners,
} from "../../invocations/components/delegation-owners.js";
import { DockedDelegationPanel } from "../../invocations/components/docked-delegation-panel.js";
import { LiveDelegationBlock } from "../../invocations/components/live-delegation-block.js";
import { DockedProcessOutputPanel } from "../../processes/components/docked-process-output-panel.js";
import { DockedProcessesPanel } from "../../processes/components/docked-processes-panel.js";
import { ProcessesIndicator } from "../../processes/components/processes-indicator.js";
import { useProcessesEnabled } from "../../processes/hooks/use-processes-enabled.js";
import { useProcessesLiveUpdates } from "../../processes/hooks/use-processes-live-updates.js";
import { useToggleProcesses } from "../../processes/hooks/use-toggle-processes.js";
import { useProfiles } from "../../profiles/api/queries.js";
import { ProviderSettingsModal } from "../../providers/components/provider-settings-modal.js";
import { useTurnSpend } from "../../spend/api/queries.js";
import { KitUpdateBar } from "../../starter-kits/components/kit-update-bar.js";
import { useTurns } from "../../telemetry/api/queries.js";
import { matchTurnsToReplies } from "../../telemetry/lib/align-turns.js";
import { useSessionBackgroundWork } from "../api/background-work.js";
import { acpSessionsKeys } from "../api/keys.js";
import {
  optimisticInsertSession,
  setSessionRunning,
  useAgentSession,
} from "../api/queries.js";
import {
  attachProviderQuietly,
  rememberSessionPair,
  useHarnessCatalogModels,
  useProviderConnections,
} from "../api/session-pair.js";
import { AgentConnectingBadge } from "../components/agent-channel-badge.js";
import { BackgroundWorkIndicator } from "../components/background-work-indicator.js";
import { ChatColumn } from "../components/chat-column.js";
import { ChatInputArea } from "../components/chat-input-area.js";
import { ChatMessage } from "../components/chat-message.js";
import { ClassicChatIdentity } from "../components/classic-chat-identity.js";
import { ClassicChatLayout } from "../components/classic-chat-layout.js";
import {
  ContinuedFromPrelude,
  ContinuedFromUnavailable,
} from "../components/continued-from-prelude.js";
import { CurveBenderAlert } from "../components/curve-bender-alert.js";
import { ModelIndicator } from "../components/model-indicator.js";
import { NewSessionOptions } from "../components/new-session-launcher.js";
import { PermissionStatusLine } from "../components/permission-prompt.js";
import { ProviderStatusLine } from "../components/provider-status-line.js";
import { QueuedPrompts } from "../components/queued-prompts.js";
import { QuietTurnLine } from "../components/quiet-turn-line.js";
import {
  RewritableMessage,
  RewriteMarker,
} from "../components/rewritable-message.js";
import { SessionPairOutdatedNotice } from "../components/session-pair-outdated-notice.js";
import { SessionPairPicker } from "../components/session-pair-picker.js";
import { SetupInstructionsCard } from "../components/setup-instructions-card.js";
import {
  appSidePanelTabs,
  SidePanelTabButtons,
} from "../components/side-panel-bar.js";
import { Terminal } from "../components/terminal.js";
import { ThreadDivider } from "../components/thread-divider.js";
import { useAcpSession } from "../hooks/use-acp-session.js";
import { useAgentSettingsModal } from "../hooks/use-agent-settings-modal.js";
import { useAppSidePanelTabs } from "../hooks/use-app-side-panel-tabs.js";
import { useChatArtifactPrompt } from "../hooks/use-chat-artifact-prompt.js";
import { useChatFormPrompt } from "../hooks/use-chat-form-prompt.js";
import { useChatScroll } from "../hooks/use-chat-scroll.js";
import {
  type ChatSectionId,
  useChatSections,
} from "../hooks/use-chat-sections.js";
import { useCurveBender } from "../hooks/use-curve-bender.js";
import { useDeleteUndelivered } from "../hooks/use-delete-undelivered.js";
import { useNewSessionChoice } from "../hooks/use-new-session-choice.js";
import { useOpenInitializationSession } from "../hooks/use-open-initialization-session.js";
import { useHasPendingPermission } from "../hooks/use-pending-permissions.js";
import { useReconciledPermissions } from "../hooks/use-reconciled-permissions.js";
import { useSenderNames } from "../hooks/use-sender-names.js";
import { useSessionTemplateId } from "../hooks/use-session-template-id.js";
import {
  pushSessionPath,
  useSessionUrlSync,
} from "../hooks/use-session-url-sync.js";
import { useSessionWatch } from "../hooks/use-session-watch.js";
import { useTakeBack } from "../hooks/use-take-back.js";
import {
  agentHoldFailureCopy,
  sessionOpenWaitLabel,
} from "../lib/agent-hold.js";
import { rememberedDock } from "../lib/agent-panels.js";
import {
  classicAppTab,
  classicDockToggle,
  classicPanel,
} from "../lib/classic-chat-layout.js";
import { composerBlock } from "../lib/composer-block.js";
import { curveBenderNotice, sharedCurveBender } from "../lib/curve-bender.js";
import { defaultKindOf } from "../lib/default-kind.js";
import { dockKey } from "../lib/dock.js";
import { draftKey } from "../lib/draft-key.js";
import { EXAMPLE_PROMPTS } from "../lib/example-prompts.js";
import { newLiveArrivals, noteArrivals } from "../lib/live-arrivals.js";
import { sendPreparation } from "../lib/send-preparation.js";
import { applySettingChanges } from "../lib/session-settings.js";
import {
  type DockedItems,
  dockedItemTab,
  hiddenSidePanelTabs,
  maximizableView,
} from "../lib/side-panel.js";
import { primaryProfileOf, subagentProfileOf } from "../lib/subagent-choice.js";
import {
  dividerLabel,
  setupMessageOf,
  threadItems,
  timeProps,
  userRunsOf,
} from "../lib/thread-items.js";
import { clearUndelivered } from "../lib/undelivered-store.js";
import { withVerdicts } from "../lib/verdicts.js";
import type { SessionError } from "../store/sessions.js";

const TELEMETRY_SETTLE_MS = 5 * 60_000;

// UNIT_BOUNDARY_DESCRIPTION: a sent message lands in the transcript a render or two after the send, so the jump to the end repeats once it is laid out and once more after this wait.
const SEND_SETTLE_MS = 300;

const NO_RUN_STARTS: readonly string[] = [];

export function ChatView() {
  const selectedAgent = useStore((s) => s.selectedAgent);
  const agentOperable = useIsAgentOperable(selectedAgent);
  const agentInaccessible = useIsAgentInaccessible(selectedAgent);
  const leavingForPublicPage = usePublicAgentFallback(
    selectedAgent,
    agentInaccessible,
  );

  useSessionUrlSync(selectedAgent);

  const slowStartIds = useSlowStartIds();
  useAgentReachability(selectedAgent);
  useSessionWatch(selectedAgent);
  useHarnessConfigWatch(selectedAgent);
  useAutoWakeOnOpen(selectedAgent);
  const restartingAgents = useStore((s) => s.restartingAgents);
  const restartingIds = useMemo(
    () => new Set(restartingAgents.keys()),
    [restartingAgents],
  );
  const agentView = useAgent(selectedAgent);
  /* UNIT_BOUNDARY_DESCRIPTION: a disabled Agent's machine is stopped and nothing starts it, so its chat offers nothing that reads from or connects to the machine — the file tree, the browser, the processes, Git Changes, a docked file or process output, and the ways to open a session elsewhere — while what the platform holds, its artifacts and settings, stays. A section or dock left open shows again once it is enabled. */
  const agentDisabled = agentView?.disabled === true;
  const runtimeOutdated = agentView?.features.liveUpdates === false;
  const agentDisplay = agentView
    ? resolveAgentDisplay(agentView, restartingIds, slowStartIds)
    : null;
  const selectedAgentName = agentView?.name ?? selectedAgent;
  const agentStarting =
    agentDisplay?.state === "starting" ||
    agentDisplay?.state === "preparing_workspace";
  const startNotice = agentStarting &&
    agentView &&
    agentDisplay &&
    hasStartNotice(agentView, agentDisplay) && (
      <AgentStartNotice agent={agentView} display={agentDisplay} />
    );
  const sessionId = useStore((s) => s.sessionId);
  const sessionMode = useStore((s) => s.sessionMode);
  const setSessionMode = useStore((s) => s.setSessionMode);
  const setSessionId = useStore((s) => s.setSessionId);
  const messages = useStore((s) => s.messages);
  const attribution = useStore((s) => s.attribution);
  const names = useSenderNames(selectedAgent);
  const shown = useMemo(
    () =>
      withVerdicts(
        messages.filter((m) => !isQueuedSend(m)),
        attribution.verdicts,
      ),
    [messages, attribution.verdicts],
  );
  const now = useNow(60_000);
  const { data: currentSession } = useAgentSession(selectedAgent, sessionId);
  const storedRunStarts = useStore((s) => s.runStarts);
  const runStarts = currentSession?.purpose ? NO_RUN_STARTS : storedRunStarts;
  const items = useMemo(
    () =>
      threadItems(shown, runStarts, {
        entries: attribution.senders,
        viewerSub: names.viewerSub,
      }),
    [shown, runStarts, attribution.senders, names.viewerSub],
  );
  const workingFor = names.otherName(attribution.turnSender) ?? undefined;
  const userRuns = useMemo(() => userRunsOf(items), [items]);
  const deleteMessage = useDeleteUndelivered(selectedAgent, sessionId);
  const sessionError = useStore((s) => s.sessionError);
  const setSessionError = useStore((s) => s.setSessionError);
  const deleteSession = useStore((s) => s.deleteSession);
  const dock = useStore((s) => s.dock);
  const openBrowser = useOpenBrowser();
  const closeBrowser = useStore((s) => s.setOpenBrowser);
  const chatSections = useChatSections(selectedAgent);
  const filesSectionOpen =
    !agentDisabled &&
    (chatSections.find((x) => x.id === "files")?.open ?? false);
  const artifactsSectionOpen =
    chatSections.find((x) => x.id === "artifacts")?.open ?? false;
  const toggleChanges = useToggleChanges();
  const toggleProcesses = useToggleProcesses();
  const processesEnabled = useProcessesEnabled() && !agentDisabled;
  useProcessesLiveUpdates(selectedAgent, processesEnabled);
  const goBack = useStore((s) => s.goBack);
  const sidePanelTab = useStore((s) => s.sidePanelTab);
  const setSidePanelTab = useStore((s) => s.setSidePanelTab);
  const rememberAgentDock = useStore((s) => s.rememberAgentDock);
  const hasPendingPermission = useHasPendingPermission();
  const setMobileScreen = useStore((s) => s.setMobileScreen);
  const terminalPaused = useStore((s) => s.terminalPaused);
  const setTerminalPaused = useStore((s) => s.setTerminalPaused);

  const terminalFreshRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const {
    resetSession,
    resumeSession,
    loadOlderMessages,
    sendPrompt,
    rewriteFrom,
    takeBackPrompt,
    stopAgent,
    chooseSessionModel,
    configureSession,
    busy,
    loadingSession,
    connectionState,
    retryChannel,
  } = useAcpSession(selectedAgent, textareaRef);
  useReconciledPermissions(connectionState);
  const channelChat = sessionMode !== SessionMode.Terminal;
  const channelLive = connectionState === "live";
  const channelLost =
    channelChat &&
    (connectionState === "reconnecting" || connectionState === "reloading");
  const channelBlocked =
    channelChat &&
    !channelLive &&
    !agentStarting &&
    (sessionId !== null || !agentOperable);
  const sendWaits =
    channelBlocked && !sessionError
      ? channelLost
        ? ("reconnecting" as const)
        : ("opening" as const)
      : null;
  const agentRunning = agentDisplay?.state === "running";
  /* UNIT_BOUNDARY_DESCRIPTION: a past session of a disabled Agent cannot open, since its transcript is read from the stopped machine; the chat says so and why, rather than waiting on a load that never comes or showing the refusal as an error. */
  const disabledSessionBlocked =
    agentDisabled &&
    sessionId !== null &&
    messages.length === 0 &&
    (loadingSession || sessionError !== null);
  const channelProblem =
    agentRunning &&
    !sessionError &&
    (sendWaits === "reconnecting" ||
      (sendWaits === "opening" && !loadingSession));
  const channelOpening =
    agentRunning && !sessionError && sendWaits === "opening" && loadingSession;

  const promptGate = {
    agentId: selectedAgent,
    sessionId,
    sessionMode,
    agentOperable,
    loadingSession,
    sendPrompt,
  };
  const sendArtifactPrompt = useChatArtifactPrompt(promptGate);

  const { openFileHandler } = useFileTree(selectedAgent);
  const { data: harnessCurrent } = useHarnessConfigCurrent(selectedAgent);
  const harnessStatusQuery = useHarnessConfigStatus(selectedAgent);
  const harnessStatus = harnessStatusQuery.data;
  const sessionTemplateId = useSessionTemplateId(selectedAgent, sessionId);
  const {
    choice,
    newSessionAgent,
    pair,
    pairSettled,
    pairHarness,
    noProviders,
    noGrantedProvider,
  } = useNewSessionChoice({
    agentId: selectedAgent,
    sessionId,
    status: harnessStatus,
    statusPending: harnessStatusQuery.isPending,
    operable: agentOperable,
    session: currentSession,
  });
  const providers = useProviderConnections(selectedAgent);
  const shared = sharedCurveBender(providers.owned);
  const routed =
    choice.kind === "picker" ? choice.routed : harnessStatus?.modelRouter;
  const notice = curveBenderNotice({ sessionId, shared, pair, pairSettled });
  const sendHarness =
    (sessionId ? currentSession?.harness : pairHarness) ?? agentView?.harness;
  const sendCatalog = useHarnessCatalogModels(
    selectedAgent,
    routed ? (sendHarness ?? null) : null,
  );
  const curveBender = useCurveBender({
    agentId: selectedAgent,
    routed,
    session:
      sessionId && currentSession
        ? {
            harness: currentSession.harness ?? null,
            model: currentSession.model ?? null,
          }
        : null,
    onChooseSessionModel: chooseSessionModel,
  });
  const setNextSessionPair = useStore((s) => s.setNextSessionPair);
  const setDraft = useStore((s) => s.setDraft);
  const { data: profiles = [] } = useProfiles(selectedAgent);
  /* UNIT_BOUNDARY_DESCRIPTION: a pick in a running chat is the next chat's default too (D90), with the profile references its values still match (QA D1, D2); a channel or scheduled session's pick stays its own. */
  const rememberSessionChoice = (
    kind: DefaultKind | null,
    pair: SessionPair,
  ) => {
    if (!selectedAgent || kind !== "chat") return;
    rememberSessionPair(selectedAgent, pair, "chat", undefined, {
      profileId:
        primaryProfileOf(
          pair,
          profiles,
          harnessStatus?.harnesses?.find((h) => h.name === pair.harness),
        )?.id ?? null,
      platformSubagentProfileId: subagentProfileOf(pair, profiles)?.id ?? null,
    });
  };
  const [providersModal, setProvidersModal] = useState<boolean | null>(null);
  const { openSettings } = useAgentSettingsModal(agentView);
  const dialog = useStore((s) => s.dialog);
  /* UNIT_BOUNDARY_DESCRIPTION: the prompt for a provider covers the chat, whether it opened by itself — the agent holds none — or the composer asked for it, and the unlock celebration waits behind it. */
  const providerPromptOpen = providersModal ?? noProviders;

  const view = useStore((s) => s.view);
  const continuesInvocation = useStore((s) =>
    selectedAgent && !sessionId
      ? s.drafts[draftKey(selectedAgent, null)]?.continuesInvocation
      : undefined,
  );
  const draftRead = useContinuedFrom(selectedAgent, continuesInvocation);
  const dropDraftContinuation = useStore((s) => s.dropDraftContinuation);
  const sessionCopy = useStore((s) => s.continuedFrom);
  const copy = sessionId
    ? sessionCopy
    : draftRead?.kind === "ready"
      ? draftRead.copy
      : null;
  const copyUnavailable =
    !sessionId && draftRead?.kind === "unavailable" ? draftRead.reason : null;
  const copyInView = copy !== null && shown[0]?.loadOlderBefore === undefined;
  const chatIdle =
    !sessionId && messages.length === 0 && continuesInvocation === undefined;
  const greeting = useAssistantGreeting(chatIdle ? selectedAgent : null);
  /* UNIT_BOUNDARY_DESCRIPTION: the celebration is mounted from the chat being the assistant's, not from the greeting: a sent message ends the greeting, and the unlock the platform made still plays here for the seconds it takes. */
  const assistantChat = useAssistantChat(selectedAgent);
  const ideas = assistantIdeas(getBrand().name);

  const {
    messagesRef,
    scrollToBottom,
    loadOlderKeepingScroll,
    showJump,
    historyShown,
  } = useChatScroll({ messages, sessionId, loadingSession, loadOlderMessages });
  const telemetryEnabled =
    useInstallCapabilities().data?.telemetryBackend ?? false;
  const delegationOwners = useDelegationOwners(messages);
  const telemetryLive = useMemo(() => {
    if (messages.some((m) => m.role === "assistant" && m.streaming))
      return true;
    let lastReplyAt = 0;
    for (const m of messages) {
      if (m.role === "assistant" && !m.notice && m.at !== undefined) {
        lastReplyAt = Math.max(lastReplyAt, Date.parse(m.at) || 0);
      }
    }
    return lastReplyAt > 0 && now.getTime() - lastReplyAt < TELEMETRY_SETTLE_MS;
  }, [messages, now]);
  const sessionTurns = useTurns(
    telemetryEnabled ? selectedAgent : null,
    telemetryEnabled ? sessionId : null,
    TELEMETRY_MAX_SINCE_HOURS,
    telemetryLive,
  );
  const turnsUnavailable =
    telemetryEnabled && sessionTurns.data?.available === false
      ? sessionTurns.data.reason
      : null;
  const turnsTruncated =
    sessionTurns.data?.available === true && sessionTurns.data.truncated;
  const turnForMessage = useMemo(() => {
    const rows =
      sessionTurns.data?.available === true ? sessionTurns.data.turns : [];
    return matchTurnsToReplies(rows, messages);
  }, [sessionTurns.data, messages]);
  const shownTurns = useMemo(
    () => [...turnForMessage.values()],
    [turnForMessage],
  );
  const { data: turnSpend } = useTurnSpend(
    selectedAgent ?? null,
    sessionId ?? null,
    shownTurns,
  );

  const harnessForks = useStore((s) => s.harnessForks);
  const queuedPrompts = useStore((s) => s.queuedPrompts);
  const queueEmpty = queuedPrompts.length === 0;
  const { data: sessionView } = useAgentSession(selectedAgent, sessionId);
  const rewritable =
    sessionView?.mode === SessionMode.Chat &&
    sessionView.type === SessionType.Regular &&
    !sessionView.threadTs &&
    !sessionView.scheduleId &&
    !sessionView.initialization;
  const canRewrite = harnessForks && rewritable;
  const setupMessageId =
    sessionView?.initialization || sessionView?.purpose
      ? setupMessageOf(shown)
      : undefined;
  const arrivalsRef = useRef(newLiveArrivals(sessionId));
  if (arrivalsRef.current.sessionId !== sessionId)
    arrivalsRef.current = newLiveArrivals(sessionId);
  const arrived = noteArrivals(arrivalsRef.current, shown, loadingSession);
  const rewritePoints = useMemo(() => rewritePointsOf(shown), [shown]);
  const takeBack = useTakeBack({
    shown,
    rewritePoints,
    sessionId,
    rewritable: rewritable === true,
    harnessForks,
    queuedPrompts,
    title: sessionView?.title ?? null,
    takeBackPrompt,
    stop: stopAgent,
  });
  const rewriting = useStore((s) => s.rewriting);
  const rewriteIndex = rewriting
    ? shown.findIndex((m) => m.id === rewriting.messageId)
    : -1;

  const sendAndFollow = useCallback(
    (...args: Parameters<typeof sendPrompt>) => {
      scrollToBottom();
      const sent = sendPrompt(...args);
      requestAnimationFrame(() => requestAnimationFrame(scrollToBottom));
      setTimeout(scrollToBottom, SEND_SETTLE_MS);
      return sent;
    },
    [scrollToBottom, sendPrompt],
  );

  const sendFormPrompt = useChatFormPrompt({
    ...promptGate,
    sendPrompt: sendAndFollow,
  });
  const { data: chatFormPreferences } = useChatFormPreferences(selectedAgent, {
    quiet: true,
  });
  const a2uiConversation = useA2uiConversation(
    messages,
    sessionId ?? "",
    chatFormPreferences,
  );
  const { withRendererMetadata } = a2uiConversation;
  const formLocksComposer = composerLocked(
    a2uiConversation.conversation,
    a2uiConversation.liveMessageId,
    chatFormPreferences,
  );
  useA2uiAutoReplies(a2uiConversation, sendFormPrompt);
  const block = composerBlock({
    agentId: selectedAgent,
    providers,
    noProviders,
    noGrantedProvider,
    sharedCurveBender: !!shared,
    formLocked: formLocksComposer,
  });
  const sendWithA2uiData = useCallback(
    (...[text, ...rest]: Parameters<typeof sendPrompt>) =>
      sendAndFollow(withRendererMetadata(text), ...rest),
    [sendAndFollow, withRendererMetadata],
  );
  const sendPrepared = useCallback(
    async (text: string, attachments?: Attachment[]) => {
      const agentId = selectedAgent;
      if (!agentId) return;
      const plan = sendPreparation({
        session: sessionId
          ? {
              harness: sendHarness ?? "",
              model: currentSession?.model ?? null,
            }
          : null,
        harness: sessionId ? null : (sendHarness ?? null),
        pair: sessionId ? null : pair,
        granted: providers.granted,
        owned: providers.owned,
        catalog: sendCatalog.data,
      });
      const attached =
        plan.attach === null
          ? true
          : await attachProviderQuietly(agentId, plan.attach);
      if (!attached) {
        setDraft(draftKey(agentId, sessionId), {
          text,
          attachments: attachments ?? [],
        });
        return;
      }
      if (plan.pair) setNextSessionPair(agentId, plan.pair);
      if (plan.model) await chooseSessionModel(plan.model);
      await sendWithA2uiData(text, attachments);
    },
    [
      selectedAgent,
      sessionId,
      currentSession,
      sendHarness,
      pair,
      providers,
      sendCatalog.data,
      setDraft,
      setNextSessionPair,
      chooseSessionModel,
      sendWithA2uiData,
    ],
  );

  const pendingResumeSessionId = useStore((s) => s.pendingResumeSessionId);
  const setPendingResumeSessionId = useStore(
    (s) => s.setPendingResumeSessionId,
  );
  const pendingResumeSessionMode = useStore((s) => s.pendingResumeSessionMode);
  const pendingResumeFresh = useStore((s) => s.pendingResumeFresh);
  useEffect(() => {
    if (!selectedAgent || !pendingResumeSessionId) return;
    const sid = pendingResumeSessionId;
    const mode = pendingResumeSessionMode;
    setPendingResumeSessionId(null);
    if (mode === SessionMode.Terminal) {
      terminalFreshRef.current = pendingResumeFresh;
      setSessionMode(mode);
      setSessionId(sid);
      return;
    }
    resumeSession(sid);
  }, [
    selectedAgent,
    pendingResumeSessionId,
    pendingResumeSessionMode,
    pendingResumeFresh,
    setPendingResumeSessionId,
    setSessionMode,
    setSessionId,
    resumeSession,
  ]);

  /* UNIT_BOUNDARY_DESCRIPTION: a session left open while its Agent was disabled never loaded; once the Agent is enabled the chat opens it again at once, which wakes the Agent, rather than showing the refusal it got while disabled and waiting for Retry. */
  const wasDisabled = useRef<{ agentId: string | null; disabled: boolean }>({
    agentId: null,
    disabled: false,
  });
  useEffect(() => {
    const before = wasDisabled.current;
    wasDisabled.current = { agentId: selectedAgent, disabled: agentDisabled };
    if (before.agentId !== selectedAgent || !before.disabled || agentDisabled)
      return;
    if (!sessionId || sessionMode === SessionMode.Terminal) return;
    if (messages.length > 0 && !sessionError) return;
    resumeSession(sessionId);
  }, [
    selectedAgent,
    agentDisabled,
    sessionId,
    sessionMode,
    messages.length,
    sessionError,
    resumeSession,
  ]);

  useOpenInitializationSession({
    agentId: selectedAgent,
    active: view === "chat" && agentView !== null && isOwnAgent(agentView),
    idle: chatIdle,
    resumeSession,
  });
  const pushSessionUrl = useCallback(
    (sid: string | null, mode: SessionMode | null) => {
      if (view !== "chat" || !selectedAgent) return;
      pushSessionPath(selectedAgent, sid, mode);
    },
    [view, selectedAgent],
  );

  const openSession = useCallback(
    (sid: string, mode?: SessionMode) => {
      pushSessionUrl(sid, mode ?? SessionMode.Chat);
      setMobileScreen("chat");
      setSessionMode(mode ?? SessionMode.Chat);
      if (mode === SessionMode.Terminal) {
        setSessionId(sid);
        return;
      }
      if (sid === sessionId && !sessionError) {
        scrollToBottom();
        return;
      }
      resumeSession(sid);
    },
    [
      sessionId,
      sessionError,
      setMobileScreen,
      setSessionMode,
      setSessionId,
      resumeSession,
      scrollToBottom,
      pushSessionUrl,
    ],
  );

  const [pairPickerOpen, setPairPickerOpen] = useState(false);
  /* UNIT_BOUNDARY_DESCRIPTION: the CurveBender notice asks which provider to use, so the panel it opens lands on that row rather than on the harness. */
  const [pairPickerFocus, setPairPickerFocus] = useState<"provider" | null>(
    null,
  );
  const setPickerOpen = (open: boolean) => {
    setPairPickerOpen(open);
    if (!open) setPairPickerFocus(null);
  };
  useEffect(() => {
    if (!sessionId) return;
    setPickerOpen(false);
  }, [sessionId]);
  const handleNewSession = useCallback(
    (pickPair = false) => {
      const afterReset = () =>
        pickPair
          ? setPairPickerOpen(true)
          : requestAnimationFrame(() => textareaRef.current?.focus());
      if (selectedAgent) clearUndelivered(draftKey(selectedAgent, null));
      if (!sessionId && messages.length === 0) {
        setMobileScreen("chat");
        afterReset();
        return;
      }
      pushSessionUrl(null, null);
      setSessionMode(SessionMode.Chat);
      resetSession();
      setMobileScreen("chat");
      afterReset();
    },
    [
      selectedAgent,
      sessionId,
      messages.length,
      resetSession,
      setMobileScreen,
      setSessionMode,
      pushSessionUrl,
    ],
  );

  const chatRequest = useStore((s) => s.chatRequest);
  const requestChat = useStore((s) => s.requestChat);
  useEffect(() => {
    if (!chatRequest) return;
    requestChat(null);
    if (chatRequest.kind === "new") handleNewSession();
    else openSession(chatRequest.sessionId, chatRequest.mode ?? undefined);
  }, [chatRequest, requestChat, handleNewSession, openSession]);

  const handleNewTerminal = useCallback(() => {
    resetSession();
    const id = crypto.randomUUID();
    terminalFreshRef.current = true;
    setSessionMode(SessionMode.Terminal);
    setSessionId(id);
    setMobileScreen("chat");
  }, [resetSession, setSessionId, setSessionMode, setMobileScreen]);

  const canOpenBrowser =
    agentView?.requireConnectionAddress === true && !agentDisabled;
  const sessionsElsewhere =
    agentView === null ||
    holds(agentView.access, "terminal") ||
    holds(agentView.access, "channels");
  const changesAvailable =
    useChangesAvailable(selectedAgent, sessionId) && !agentDisabled;
  // UNIT_BOUNDARY_DESCRIPTION: the browser, changes and delegation docks belong to one agent, so a dock left by a previously selected agent counts as nothing docked here, and neither does a Git Changes panel while the agent has no repository.
  const shownDock =
    dock === null ||
    (agentDisabled && (dock.kind === "file" || dock.kind === "process-output"))
      ? null
      : dock.kind === "browser" ||
          dock.kind === "changes" ||
          dock.kind === "processes"
        ? dock.agentId === selectedAgent &&
          (dock.kind !== "processes" || processesEnabled) &&
          (dock.kind !== "changes" || changesAvailable)
          ? dock
          : null
        : dock.kind === "delegation"
          ? dock.driverAgentId === selectedAgent
            ? dock
            : null
          : dock.kind === "process-output" && !processesEnabled
            ? null
            : dock;
  const docked: DockedItems = {
    file: shownDock?.kind === "file",
    artifact: shownDock?.kind === "artifact",
    processOutput:
      shownDock?.kind === "process-output" && selectedAgent !== null,
    changes: shownDock?.kind === "changes",
    processes: shownDock?.kind === "processes",
    browser: shownDock?.kind === "browser" && canOpenBrowser,
    delegation: shownDock?.kind === "delegation",
  };
  const appTabs = useAppSidePanelTabs();
  const hiddenTabs = hiddenSidePanelTabs({
    agent: true,
    artifacts: true,
    canOpenBrowser,
    changes: changesAvailable,
    processesEnabled,
  });
  const dockedTab = dockedItemTab(docked);
  const classicTab = classicAppTab(sidePanelTab, hiddenTabs);
  const shownClassicPanel = classicPanel(dockedTab !== null);
  const dockedItem = dockedTab && dockKey(shownDock);
  const [phoneHiddenDock, setPhoneHiddenDock] = useState<string | null>(null);
  const dockHiddenOnPhone =
    phoneHiddenDock !== null && phoneHiddenDock === dockedItem;
  const revealDock = () => {
    setPhoneHiddenDock(null);
    if (selectedAgent)
      rememberAgentDock(selectedAgent, rememberedDock(shownDock));
    if (classicTab !== null) setSidePanelTab(null);
  };
  const classicToggle = (item: "browser" | "changes" | "processes") =>
    classicDockToggle({
      docked: docked[item],
      front: dockedTab === item,
      panel: shownClassicPanel,
      hiddenOnPhone: dockHiddenOnPhone,
    });
  const browserToggle = classicToggle("browser");
  const changesToggle = classicToggle("changes");
  const processesToggle = classicToggle("processes");
  /* UNIT_BOUNDARY_DESCRIPTION: the running count and the agent menu's Processes go through the same toggle as the browser and changes: a dock hidden on a phone comes back to view, and opening asks to discard an unsaved draft first. The running count only shows the processes; it never takes them away. */
  const showProcesses = () => {
    if (!selectedAgent) return;
    if (processesToggle.click === "reveal") revealDock();
    else if (processesToggle.click === "open")
      void toggleProcesses(selectedAgent);
  };
  /* UNIT_BOUNDARY_DESCRIPTION: every way into the Agent's settings from its chat — the top bar's name and wrench, a reply's agent name, the empty chat's avatar, and the model pickers' provider links at the Providers section — opens the same modal over the chat; the modal links to the full page. */
  const handleConfigureSandbox = useCallback(
    () => openSettings("setup"),
    [openSettings],
  );

  /* UNIT_BOUNDARY_DESCRIPTION: the agent menu's Artifacts and File tree open or close their section beside the conversation; on a phone, where the sections are a screen of their own, they open it there. */
  const toggleSection = (id: ChatSectionId) => {
    const section = chatSections.find((x) => x.id === id);
    if (!section) return;
    if (isMobile()) {
      section.setOpen(true);
      setMobileScreen("files");
      return;
    }
    section.setOpen(!section.open);
  };

  const handleBack = useCallback(() => {
    resetSession();
    goBack();
  }, [resetSession, goBack]);

  const lastMessage = shown[shown.length - 1];
  const statusLineInThread =
    lastMessage?.role === "assistant" && !lastMessage.notice;

  const dockPanel =
    shownDock?.kind === "browser" && canOpenBrowser ? (
      <DockedBrowserPanel
        key={shownDock.agentId}
        agentId={shownDock.agentId}
        agentName={selectedAgentName ?? shownDock.agentId}
      />
    ) : shownDock?.kind === "delegation" ? (
      <DockedDelegationPanel
        key={shownDock.id}
        driverAgentId={shownDock.driverAgentId}
        id={shownDock.id}
      />
    ) : shownDock?.kind === "file" ? (
      <DockedFilePanel onOpenFile={openFileHandler} />
    ) : shownDock?.kind === "artifact" ? (
      <DockedArtifactPanel
        key={shownDock.id}
        agentId={selectedAgent}
        onSendPrompt={sendArtifactPrompt}
      />
    ) : shownDock?.kind === "changes" ? (
      <DockedChangesPanel
        key={`${shownDock.agentId}:${sessionId ?? ""}`}
        agentId={shownDock.agentId}
        sessionId={sessionId}
      />
    ) : shownDock?.kind === "processes" ? (
      <DockedProcessesPanel
        key={shownDock.agentId}
        agentId={shownDock.agentId}
      />
    ) : shownDock?.kind === "process-output" && selectedAgent ? (
      <DockedProcessOutputPanel
        key={shownDock.key}
        agentId={selectedAgent}
        outputKey={shownDock.key}
      />
    ) : null;

  const notices = (
    <>
      {runtimeOutdated && <RuntimeOutdatedNotice agentId={selectedAgent} />}
      <ContributionGapNotice agentId={selectedAgent} />
      <WorkspaceFailureNotice agentId={selectedAgent} />
    </>
  );

  const emptyChat =
    !loadingSession &&
    !sessionError &&
    conversationEmpty(messages, queuedPrompts) &&
    continuesInvocation === undefined &&
    copy === null;

  const conversation =
    sessionMode === SessionMode.Terminal && selectedAgent && sessionId ? (
      <div className="flex min-h-0 flex-1 flex-col">
        <Terminal
          key={sessionId}
          agentId={selectedAgent}
          sessionId={sessionId}
          fresh={terminalFreshRef.current}
          autoConnect={!terminalPaused && agentOperable}
          onConnected={() => {
            terminalFreshRef.current = false;
            setTerminalPaused(false);
          }}
          onFirstSubmit={() => {
            optimisticInsertSession(
              selectedAgent,
              sessionId,
              SessionMode.Terminal,
              true,
            );
            queryClient.invalidateQueries({
              queryKey: acpSessionsKeys.agent(selectedAgent),
            });
          }}
          onSubmit={() => setSessionRunning(selectedAgent, sessionId, true)}
          onSessionMoved={setSessionId}
        />
      </div>
    ) : (
      <>
        <div className="@container relative flex flex-1 flex-col min-h-0">
          {channelProblem && (
            <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center px-4">
              <AgentReconnectingNotice
                name={selectedAgentName ?? "the agent"}
                state={sendWaits === "reconnecting" ? "lost" : "connecting"}
                onRetry={retryChannel}
              />
            </div>
          )}
          <div ref={messagesRef} className="flex-1 overflow-y-auto">
            <ChatColumn className="px-2 @xs/chat:px-4 @xl/chat:px-8 py-8 flex flex-col gap-8 min-h-full">
              {disabledSessionBlocked && (
                <p
                  className="py-20 text-center text-sm text-muted-foreground"
                  data-testid="disabled-session-notice"
                >
                  {selectedAgentName} is disabled, so this session can't be
                  opened: its conversation is kept on the agent's stopped
                  machine. Enable it to read and continue the session.
                </p>
              )}
              {!historyShown && !sessionError && !disabledSessionBlocked && (
                <div className="py-20 flex items-center justify-center gap-3 text-sm text-muted-foreground">
                  <Spinner size={20} />
                  {sessionOpenWaitLabel(agentDisplay?.state)}
                </div>
              )}
              {loadingSession && startNotice && (
                <div className="flex justify-center">{startNotice}</div>
              )}
              {!loadingSession && sessionError && !disabledSessionBlocked && (
                <SessionErrorCard
                  error={sessionError}
                  onRetry={() => resumeSession(sessionError.sessionId)}
                  onDelete={async () => {
                    if (!(await deleteSession(sessionError.sessionId))) return;
                    setSessionError(null);
                  }}
                />
              )}
              {emptyChat && greeting.kind === "greeting" && selectedAgent && (
                <AssistantGreeting
                  greeting={greeting.copy}
                  avatar={agentView?.avatar ?? null}
                  agentId={selectedAgent}
                  sessionId={sessionId}
                  onConfigure={handleConfigureSandbox}
                  onPicked={() => textareaRef.current?.focus()}
                />
              )}
              {emptyChat && greeting.kind === "loading" && (
                <div className="flex-1" />
              )}
              {emptyChat && greeting.kind === "none" && (
                <div className="flex flex-1 flex-col items-center justify-center text-center">
                  <h2 aria-label={selectedAgentName ?? undefined}>
                    <button
                      type="button"
                      onClick={handleConfigureSandbox}
                      aria-label={`${selectedAgentName ?? "Agent"} settings`}
                      className="group mb-2 flex cursor-pointer flex-col items-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {agentView && (
                        <AgentAvatar
                          name={agentView.name}
                          avatar={agentView.avatar}
                          size={96}
                          mood={avatarMood(agentDisplay?.state, agentView)}
                          className="transition-opacity group-hover:opacity-80"
                        />
                      )}
                      <span className="mt-3 flex items-center gap-2">
                        <span className="text-xl font-bold text-foreground underline-offset-4 group-hover:underline">
                          {selectedAgentName}
                        </span>
                      </span>
                    </button>
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {agentDisabled
                      ? `${selectedAgentName} is disabled. Enable it to chat or open a session.`
                      : sessionsElsewhere
                        ? "Send a message to begin or open a new session in:"
                        : "Send a message to begin."}
                  </p>
                  {agentView && !agentDisabled && (
                    <NewSessionOptions
                      agent={agentView}
                      onNewTerminal={handleNewTerminal}
                    />
                  )}
                  {startNotice && <div className="mt-6">{startNotice}</div>}
                </div>
              )}
              {copyInView && (
                <ContinuedFromPrelude
                  copy={copy}
                  avatarAgent={agentView ?? undefined}
                />
              )}
              {copyUnavailable !== null && selectedAgent && (
                <ContinuedFromUnavailable
                  reason={copyUnavailable}
                  onDrop={() => dropDraftContinuation(selectedAgent)}
                />
              )}
              <A2uiActionProvider value={sendFormPrompt}>
                <A2uiConversationProvider value={a2uiConversation}>
                  <DelegationOwnersProvider value={delegationOwners}>
                    {items.map((item) => {
                      if (item.kind === "divider") {
                        return (
                          <ThreadDivider
                            key={item.key}
                            label={dividerLabel(item, now, names.nameOf)}
                          />
                        );
                      }
                      if (userRuns.inner.has(item.message.id)) return null;
                      const turn = turnForMessage.get(item.message.id);
                      const members = userRuns.runs.get(item.message.id) ?? [
                        item.message,
                      ];
                      const lastIndex = item.index + members.length - 1;
                      const chatMessage = (actions?: ReactNode) => {
                        const bubbles = members.map((m, k) =>
                          m.id === setupMessageId ? (
                            <SetupInstructionsCard
                              key={m.id}
                              message={m}
                              purpose={sessionView?.purpose}
                            />
                          ) : (
                            <ChatMessage
                              key={m.id}
                              message={m}
                              continued={k > 0}
                              arriving={arrived.has(m.id)}
                              avatarAgent={agentView ?? undefined}
                              onAgentClick={handleConfigureSandbox}
                              footer={
                                k === members.length - 1 ? actions : undefined
                              }
                              isLast={item.index + k === shown.length - 1}
                              workingFor={workingFor}
                              showModel={runStarts.length > 0}
                              {...timeProps(m.at, now)}
                              hasPendingPermission={hasPendingPermission}
                              pendingNotice={
                                item.index + k === shown.length - 1
                                  ? startNotice
                                  : undefined
                              }
                              onRetry={sendPrompt}
                              onFileClick={openFileHandler}
                              onDelete={deleteMessage}
                              onLoadOlder={loadOlderKeepingScroll}
                              turn={turn}
                              turnSpend={
                                turn ? turnSpend?.get(turn.turnId) : undefined
                              }
                              agentId={selectedAgent ?? undefined}
                              sessionId={sessionId ?? undefined}
                            />
                          ),
                        );
                        return members.length === 1 ? (
                          bubbles[0]
                        ) : (
                          <div className="flex flex-col gap-5">{bubbles}</div>
                        );
                      };
                      const runMessage: Message =
                        members.length === 1
                          ? item.message
                          : {
                              ...item.message,
                              parts: members.flatMap((m) =>
                                m.parts.filter((p) => p.kind === "text"),
                              ),
                            };
                      const upTo = rewritePoints.get(item.message.id);
                      const editingHere =
                        rewriting?.messageId === item.message.id;
                      const doomed =
                        rewriting?.mode === "rewind" &&
                        rewriteIndex !== -1 &&
                        item.index > rewriteIndex;
                      const content =
                        canRewrite && rewritePoints.has(item.message.id) ? (
                          <RewritableMessage
                            message={runMessage}
                            enabled={queueEmpty && !busy}
                            onRewrite={(mode, text) =>
                              rewriteFrom({
                                messageId: item.message.id,
                                upToMessageId: upTo,
                                mode,
                                text,
                                title: sessionView?.title ?? null,
                              })
                            }
                          >
                            {chatMessage}
                          </RewritableMessage>
                        ) : (
                          chatMessage()
                        );
                      return (
                        <Fragment key={item.message.id}>
                          {doomed ? (
                            <div className="opacity-30 grayscale">
                              {content}
                            </div>
                          ) : (
                            content
                          )}
                          {editingHere && rewriting && (
                            <RewriteMarker
                              mode={rewriting.mode}
                              following={shown.length - 1 - lastIndex}
                            />
                          )}
                        </Fragment>
                      );
                    })}
                  </DelegationOwnersProvider>
                </A2uiConversationProvider>
              </A2uiActionProvider>
              {selectedAgent && (
                <LiveDelegationBlock
                  driverAgentId={selectedAgent}
                  sessionId={sessionId}
                  busy={busy}
                  claimed={delegationOwners}
                />
              )}
              {!agentStarting && (
                <QuietTurnLine templateId={sessionTemplateId} />
              )}
              <QueuedPrompts onFileClick={openFileHandler} />
              {telemetryEnabled && sessionTurns.isError && (
                <p className="py-1 text-2xs text-muted-foreground/70">
                  Telemetry for this session could not be read.
                </p>
              )}
              {turnsUnavailable && (
                <p className="py-1 text-2xs text-muted-foreground/70">
                  {turnsUnavailable}
                </p>
              )}
              {turnsTruncated && (
                <p className="py-1 text-2xs text-muted-foreground/70">
                  Older turns in this session are past the telemetry display cap
                  and are not shown.
                </p>
              )}
              {!statusLineInThread && <PermissionStatusLine />}
              <ProviderStatusLine templateId={sessionTemplateId} busy={busy} />
            </ChatColumn>
          </div>

          {showJump && (
            <button
              onClick={scrollToBottom}
              className="absolute left-1/2 -translate-x-1/2 bottom-3 z-raised hidden @[11rem]:inline-flex items-center whitespace-nowrap gap-1.5 h-[35px] rounded-full border border-border bg-background px-3 text-sm font-normal text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08)] hover:bg-muted transition-colors"
            >
              <ArrowDown size={16} />
              Jump to latest
            </button>
          )}
        </div>

        {agentView?.disabled ? (
          <div className="pb-4">
            <AgentDisabledNotice agent={agentView} />
          </div>
        ) : (
          <div className="pb-4">
            {assistantChat && (
              <AssistantUnlockCelebration
                covered={providerPromptOpen || dialog !== null}
              />
            )}
            <KitUpdateBar agentId={selectedAgent} />
            <HomeVolumeBar agentId={selectedAgent} />
            <CurveBenderAlert
              variant={notice}
              onTry={curveBender.tryIt}
              onPickProvider={() => {
                setPairPickerFocus("provider");
                setPairPickerOpen(true);
              }}
            />
            {assistantChat &&
              selectedAgent &&
              !(emptyChat && greeting.kind !== "none") && (
                <div className="px-2 @xs/chat:px-4 @xl/chat:px-8">
                  <ChatColumn>
                    <TrySomethingNew
                      key={sessionId ?? "new"}
                      ideas={ideasNotStarted(ideas, messages)}
                      agentId={selectedAgent}
                      sessionId={sessionId}
                      onPicked={() => textareaRef.current?.focus()}
                    />
                  </ChatColumn>
                </div>
              )}
            <ChatInputArea
              textareaRef={textareaRef}
              busy={busy}
              loadingSession={loadingSession}
              onSend={sendPrepared}
              onStop={stopAgent}
              onTakeBack={takeBack}
              blockedReason={block?.reason ?? null}
              sendWaits={sendWaits}
              stopBlockedReason={
                channelBlocked
                  ? "Waiting for the agent's connection — Stop works once it is up."
                  : null
              }
              channelLive={channelLive}
              harness={sendHarness ?? null}
              emptyPlaceholder={
                (loadingSession || sendWaits === "opening") &&
                messages.length === 0
                  ? "Loading the conversation — your message sends once it opens."
                  : greeting.kind === "greeting"
                    ? greeting.copy.placeholder
                    : null
              }
              examples={
                emptyChat && greeting.kind === "none" ? EXAMPLE_PROMPTS : null
              }
              onOpenSettings={openSettings}
              onBlockedClick={
                block?.kind === "connect"
                  ? () => setProvidersModal(true)
                  : block?.kind === "attach"
                    ? () => setPairPickerOpen(true)
                    : undefined
              }
            />
            {!hasPendingPermission &&
              (choice.kind === "picker" || choice.kind === "pending") && (
                <div className="px-2 @xs/chat:px-4 @xl/chat:px-8">
                  <ChatColumn>
                    {choice.kind === "picker" ? (
                      <SessionPairPicker
                        agentId={choice.agentId}
                        carried={choice.carried}
                        defaultHarness={choice.defaultHarness}
                        routed={choice.routed}
                        open={pairPickerOpen}
                        initialFocus={pairPickerFocus ?? undefined}
                        onOpenChange={setPickerOpen}
                        onConnectProviders={() => setProvidersModal(true)}
                        onManageProviders={() => openSettings("providers")}
                      />
                    ) : (
                      <SessionPairPicker
                        agentId={choice.agentId}
                        agentHarness={agentView?.harness}
                        pending
                        open={pairPickerOpen}
                        onOpenChange={setPickerOpen}
                        onConnectProviders={() => setProvidersModal(true)}
                      />
                    )}
                  </ChatColumn>
                </div>
              )}
            {!hasPendingPermission &&
              choice.kind !== "picker" &&
              choice.kind !== "pending" && (
                <div className="px-2 @xs/chat:px-4 @xl/chat:px-8">
                  <ChatColumn>
                    {choice.kind === "outdated" ? (
                      <SessionPairOutdatedNotice agentId={choice.agentId} />
                    ) : choice.kind === "session" &&
                      selectedAgent &&
                      currentSession ? (
                      <div className="flex min-w-0 items-center justify-between gap-3">
                        <ModelIndicator
                          agentId={selectedAgent}
                          sessionId={sessionId}
                          harness={choice.harness}
                          provider={currentSession.provider ?? null}
                          model={currentSession.model ?? null}
                          settings={currentSession.settings}
                          carried={harnessStatus?.harnesses ?? []}
                          routed={harnessStatus?.modelRouter ?? false}
                          turnRunning={busy}
                          onChoose={(value, change = {}) => {
                            const remember = () =>
                              rememberSessionChoice(
                                defaultKindOf(sessionView?.type),
                                {
                                  harness: choice.harness,
                                  provider: currentSession.provider ?? null,
                                  model: value,
                                  settings: applySettingChanges(
                                    currentSession.settings ?? {},
                                    change,
                                  ),
                                },
                              );
                            void chooseSessionModel(value, () =>
                              Object.keys(change).length > 0
                                ? void configureSession(
                                    change,
                                    null,
                                    false,
                                    remember,
                                  )
                                : remember(),
                            );
                          }}
                          onConfigure={(change) =>
                            void configureSession(change, null, false, () =>
                              rememberSessionChoice(
                                defaultKindOf(sessionView?.type),
                                {
                                  harness: choice.harness,
                                  provider: currentSession.provider ?? null,
                                  model: currentSession.model ?? null,
                                  settings: applySettingChanges(
                                    currentSession.settings ?? {},
                                    change,
                                  ),
                                },
                              ),
                            )
                          }
                          onToolApproval={(change) =>
                            void configureSession(change)
                          }
                          onNewSession={() => handleNewSession(true)}
                          onManageProviders={() => openSettings("providers")}
                        />
                        <SessionPullRequests
                          repositories={currentSession.repositories}
                        />
                      </div>
                    ) : choice.kind === "defaults" ? (
                      <Button
                        variant="link"
                        size="inline"
                        tone="muted"
                        className="pl-3 text-sm"
                        onClick={() => openSettings("providers")}
                      >
                        {harnessCurrent?.model
                          ? `${harnessCurrent.model} · Configure defaults`
                          : "Configure defaults"}
                      </Button>
                    ) : null}
                  </ChatColumn>
                </div>
              )}
            {!hasPendingPermission && selectedAgent && (
              <div className="px-2 @xs/chat:px-4 @xl/chat:px-8">
                <ChatColumn>
                  <DefaultModelNotice agentId={selectedAgent} />
                </ChatColumn>
              </div>
            )}
          </div>
        )}
      </>
    );

  return (
    <div className="flex flex-col h-full bg-background relative overflow-hidden">
      {}
      {providerPromptOpen && (
        <ProviderSettingsModal
          agentId={newSessionAgent}
          onClose={() => setProvidersModal(false)}
        />
      )}
      {}
      <ClassicChatLayout
        identity={
          <ClassicChatIdentity
            agent={agentView}
            name={selectedAgentName}
            artifacts={{
              open: artifactsSectionOpen,
              onToggle: () => toggleSection("artifacts"),
            }}
            files={
              agentDisabled
                ? null
                : {
                    open: filesSectionOpen,
                    onToggle: () => toggleSection("files"),
                  }
            }
            browser={
              canOpenBrowser && selectedAgent
                ? {
                    open: browserToggle.pressed,
                    onToggle: () => {
                      if (browserToggle.click === "close") closeBrowser(null);
                      else if (browserToggle.click === "open")
                        void openBrowser(selectedAgent);
                      else revealDock();
                    },
                  }
                : null
            }
            processes={
              processesEnabled && selectedAgent
                ? {
                    open: processesToggle.pressed,
                    onToggle: () => {
                      if (processesToggle.click === "close")
                        void toggleProcesses(null);
                      else showProcesses();
                    },
                  }
                : null
            }
            changes={
              changesAvailable && selectedAgent
                ? () => {
                    if (changesToggle.click === "close")
                      void toggleChanges(null);
                    else if (changesToggle.click === "open")
                      void toggleChanges(selectedAgent);
                    else revealDock();
                  }
                : null
            }
            onOpenSettings={openSettings}
          />
        }
        status={
          <>
            {processesEnabled && (
              <ProcessesIndicator
                agentId={selectedAgent}
                onOpen={showProcesses}
              />
            )}
            <ChatHeaderStatus
              selectedAgent={selectedAgent}
              agent={agentView}
              busy={busy}
              sessionId={sessionId}
              processesEnabled={processesEnabled}
              channelOpening={channelOpening}
              agentName={selectedAgentName ?? "the agent"}
            />
          </>
        }
        newChat={
          selectedAgent ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleNewSession()}
            >
              <Add size={16} />
              New chat
            </Button>
          ) : null
        }
        activity={
          <SidePanelTabButtons
            tabs={appSidePanelTabs(hiddenTabs)}
            active={classicTab}
            onSelect={(tab) => setSidePanelTab(tab === classicTab ? null : tab)}
            placement="top-bar"
            {...appTabs}
          />
        }
        notices={notices}
        agentId={selectedAgent}
        agentName={selectedAgentName}
        processesEnabled={processesEnabled}
        filesAvailable={!agentDisabled}
        onOpenFile={openFileHandler}
        panel={shownClassicPanel}
        dockHiddenOnPhone={dockHiddenOnPhone}
        dock={dockPanel}
        maximizable={
          shownClassicPanel === "dock"
            ? maximizableView(
                dockedTab,
                true,
                shownDock?.kind === "file" ? shownDock.path : null,
                shownDock?.kind === "artifact" ? shownDock.id : null,
              )
            : null
        }
        onClosePanel={() => {
          setPhoneHiddenDock(dockedItem);
          if (selectedAgent) rememberAgentDock(selectedAgent, undefined);
          setSidePanelTab(null);
          setMobileScreen("chat");
        }}
      >
        {conversation}
      </ClassicChatLayout>

      {leavingForPublicPage ? (
        <AgentInaccessibleOverlay onLeave={goBack} />
      ) : selectedAgent &&
        !agentInaccessible &&
        !agentOperable &&
        takesOverChat(agentDisplay?.state ?? null) ? (
        <AgentUnavailableOverlay
          agent={agentView}
          display={agentDisplay}
          name={selectedAgentName ?? ""}
          onBack={handleBack}
        />
      ) : null}
    </div>
  );
}

function ChatHeaderStatus({
  selectedAgent,
  agent,
  busy,
  sessionId,
  processesEnabled,
  channelOpening,
  agentName,
}: {
  selectedAgent: string | null;
  agent: AgentView | null;
  busy: boolean;
  sessionId: string | null;
  processesEnabled: boolean;
  channelOpening: boolean;
  agentName: string;
}) {
  const backgroundWork = useSessionBackgroundWork(selectedAgent, sessionId);
  return (
    <>
      {!processesEnabled && <BackgroundWorkIndicator items={backgroundWork} />}
      {channelOpening && (
        <AgentConnectingBadge key={sessionId ?? "new"} name={agentName} />
      )}
      <ImportInProgressBadge agentId={selectedAgent} />
      {agent && <GatewayFailureBadge agent={agent} />}
      {!busy && agent && (
        <>
          <ContributionFailuresBadge failures={agentFailures(agent)} />
          <UnsupportedContributionsBadge agent={agent} />
        </>
      )}
    </>
  );
}

const RESUME_FAILURE_COPY: Record<
  SessionError["kind"],
  { title: string; body: string }
> = {
  unavailable: {
    title: "Can't open this conversation",
    body: "It may have been deleted, or the link may point somewhere you can't open.",
  },
  orphaned: {
    title: "This conversation can't be reopened",
    body: "The agent still lists it but no longer holds its history. Deleting it clears the leftover entry from the list.",
  },
  connection: {
    title: "Can't reach the agent",
    body: "The agent didn't answer. It may still be starting — try again in a moment.",
  },
  agent: {
    title: "The agent isn't ready",
    body: "The conversation is kept.",
  },
  other: {
    title: "Can't open this conversation",
    body: "The agent still has it, but it wouldn't load.",
  },
};

const RESUME_FAILURE_ACTION: Record<
  SessionError["kind"],
  "retry" | "delete" | null
> = {
  unavailable: null,
  orphaned: "delete",
  connection: "retry",
  agent: "retry",
  other: "retry",
};

function SessionErrorCard({
  error,
  onRetry,
  onDelete,
}: {
  error: SessionError;
  onRetry: () => void;
  onDelete: () => void;
}) {
  const copy = RESUME_FAILURE_COPY[error.kind];
  const { title } = copy;
  const held =
    error.kind === "agent" && error.agentCause !== undefined
      ? agentHoldFailureCopy({ cause: error.agentCause })
      : null;
  const body =
    held === null
      ? copy.body
      : [
          held.cause,
          copy.body,
          held.ownInstruction ? null : "Retry once the agent is up.",
        ]
          .filter((part) => part !== null)
          .join(" ");
  const action = RESUME_FAILURE_ACTION[error.kind];
  return (
    <Callout tone="danger" className="my-4 flex flex-col gap-3 anim-in">
      <div className="flex items-start gap-3">
        <Warning size={20} className="text-danger shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <h3 className="text-md font-bold text-foreground mb-1">{title}</h3>
          <p className="text-sm text-muted-foreground break-words">{body}</p>
        </div>
      </div>
      {}
      {action !== null && (
        <div className="flex items-center gap-2 flex-wrap">
          {action === "delete" ? (
            <Button variant="destructive" size="sm" onClick={onDelete}>
              <TrashCan size={12} /> Delete this session
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={onRetry}>
              <Renew size={14} /> Retry
            </Button>
          )}
        </div>
      )}
    </Callout>
  );
}
