// @vitest-environment happy-dom
// TEST_OVERVIEW: A running Agent whose connection dropped keeps its chat on screen: the takeover overlay is only for an Agent with no chat to keep, the chat shows a one-line reconnecting notice, and the composer keeps taking typing. A send while the channel dropped stays in the draft, a send while the channel first opens is held and goes out once it is live, and a Stop and a permission answer are refused until the Agent answers again. What is on screen is not rebuilt when the Session's load answers.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionMode, SessionType } from "api-server-api";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  operable: false,
  state: "running" as string,
  disabled: false,
  connectionState: "reconnecting" as string,
  retryChannel: vi.fn(),
  resumeSession: vi.fn(),
  resetSession: vi.fn(),
  busy: false,
  loadingSession: false,
  sendPrompt: vi.fn(async () => {}),
  stopAgent: vi.fn(async () => {}),
  greeting: { kind: "none" } as
    | { kind: "none" }
    | { kind: "loading" }
    | { kind: "greeting"; copy: unknown },
  assistantChat: false,
  sessionView: undefined as unknown,
}));

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const nullComponent = () => null;

function mockModule(path: string, exports: Record<string, unknown>): void {
  vi.doMock(path, () => exports);
}

const components = new Map<string, string[]>();
for (const [path, names] of [
  [
    "../../modules/agents/components/avatar/agent-avatar.js",
    ["AgentAvatar", "avatarMood"],
  ],
  [
    "../../modules/agents/components/agent-disabled-notice.js",
    ["AgentDisabledNotice"],
  ],
  [
    "../../modules/agents/components/agent-start-notice.js",
    ["AgentStartNotice", "hasStartNotice"],
  ],
  [
    "../../modules/agents/components/contribution-failures-badge.js",
    ["ContributionFailuresBadge", "agentFailures"],
  ],
  [
    "../../modules/agents/components/contribution-gap-notice.js",
    ["ContributionGapNotice"],
  ],
  [
    "../../modules/agents/components/workspace-failure-notice.js",
    ["WorkspaceFailureNotice"],
  ],

  [
    "../../modules/agents/components/gateway-failure-badge.js",
    ["GatewayFailureBadge"],
  ],
  [
    "../../modules/agents/components/unsupported-contributions-badge.js",
    ["UnsupportedContributionsBadge"],
  ],
  [
    "../../modules/agents/components/default-model-notice.js",
    ["DefaultModelNotice"],
  ],
  [
    "../../modules/agents/components/agent-inaccessible-overlay.js",
    ["AgentInaccessibleOverlay"],
  ],
  ["../../modules/sessions/components/queued-prompts.js", ["QueuedPrompts"]],
  ["../../modules/sessions/components/quiet-turn-line.js", ["QuietTurnLine"]],
  [
    "../../modules/sessions/components/provider-status-line.js",
    ["ProviderStatusLine"],
  ],
  ["../../modules/sessions/components/model-indicator.js", ["ModelIndicator"]],
  [
    "../../modules/sessions/components/background-work-indicator.js",
    ["BackgroundWorkIndicator"],
  ],
  ["../../modules/starter-kits/components/kit-update-bar.js", ["KitUpdateBar"]],
  ["../../modules/files/components/home-volume-bar.js", ["HomeVolumeBar"]],
  ["../../modules/files/components/docked-file-panel.js", ["DockedFilePanel"]],
  [
    "../../modules/files/components/import-in-progress-badge.js",
    ["ImportInProgressBadge"],
  ],
  [
    "../../modules/artifacts/components/docked-artifact-panel.js",
    ["DockedArtifactPanel"],
  ],
  [
    "../../modules/browser/components/docked-browser-panel.js",
    ["DockedBrowserPanel"],
  ],
  [
    "../../modules/changes/components/docked-changes-panel.js",
    ["DockedChangesPanel"],
  ],
  [
    "../../modules/invocations/components/docked-delegation-panel.js",
    ["DockedDelegationPanel"],
  ],
  [
    "../../modules/invocations/components/live-delegation-block.js",
    ["LiveDelegationBlock"],
  ],
  [
    "../../modules/processes/components/docked-process-output-panel.js",
    ["DockedProcessOutputPanel"],
  ],
  [
    "../../modules/processes/components/processes-indicator.js",
    ["ProcessesIndicator"],
  ],
  [
    "../../modules/changes/components/session-pull-requests.js",
    ["SessionPullRequests"],
  ],
  [
    "../../modules/sessions/components/side-panel-bar.js",
    ["SidePanelTabButtons", "appSidePanelTabs"],
  ],
  [
    "../../modules/sessions/components/session-pair-picker.js",
    ["SessionPairPicker"],
  ],
  [
    "../../modules/sessions/components/session-pair-outdated-notice.js",
    ["SessionPairOutdatedNotice"],
  ],
  [
    "../../modules/providers/components/provider-settings-modal.js",
    ["ProviderSettingsModal"],
  ],
  ["../../modules/sessions/components/terminal.js", ["Terminal"]],
  [
    "../../modules/sessions/components/continued-from-prelude.js",
    ["ContinuedFromPrelude", "ContinuedFromUnavailable"],
  ],
  [
    "../../modules/sessions/components/curve-bender-alert.js",
    ["CurveBenderAlert"],
  ],
  [
    "../../modules/sessions/components/setup-instructions-card.js",
    ["SetupInstructionsCard"],
  ],
  ["../../modules/sessions/components/thread-divider.js", ["ThreadDivider"]],
  [
    "../../modules/sessions/components/classic-chat-identity.js",
    ["ClassicChatIdentity"],
  ],
  [
    "../../modules/agents/components/editable-agent-identity.js",
    ["EditableAgentIdentity"],
  ],
] as const)
  components.set(path, [...names]);

for (const [path, names] of components) {
  const exports: Record<string, unknown> = {};
  for (const name of names)
    exports[name as string] =
      name.startsWith("has") || name.startsWith("agent")
        ? () => false
        : nullComponent;
  mockModule(path, exports);
}

mockModule("../../modules/sessions/components/new-session-launcher.js", {
  NewSessionOptions: () =>
    createElement("div", { "data-testid": "new-session-launcher" }),
});

mockModule("../../modules/sessions/components/classic-chat-layout.js", {
  ClassicChatLayout: (props: {
    identity: unknown;
    notices: unknown;
    status: unknown;
    newChat?: unknown;
    children: unknown;
  }) =>
    createElement(
      "div",
      {},
      props.identity as never,
      props.status as never,
      props.newChat as never,
      props.notices as never,
      props.children as never,
    ),
});
mockModule("../../modules/sessions/components/chat-column.js", {
  ChatColumn: (props: { children: unknown }) =>
    createElement("div", {}, props.children as never),
});
mockModule("../../modules/sessions/hooks/use-skill-commands.js", {
  useSkillCommands: () => [],
});
mockModule("../../modules/sessions/hooks/use-sender-names.js", {
  useSenderNames: () => ({
    viewerSub: null,
    otherName: () => null,
    nameOf: () => "",
  }),
});
mockModule("../../modules/sessions/hooks/use-session-url-sync.js", {
  useSessionUrlSync: vi.fn(),
  pushSessionPath: vi.fn(),
});
mockModule("../../modules/sessions/hooks/use-session-watch.js", {
  useSessionWatch: vi.fn(),
});
mockModule("../../modules/sessions/hooks/use-take-back.js", {
  useTakeBack: () => null,
});
mockModule("../../modules/sessions/hooks/use-new-session-choice.js", {
  useNewSessionChoice: () => ({
    choice: { kind: "none" },
    newSessionAgent: null,
    pair: null,
    pairHarness: null,
    noProviders: false,
    noGrantedProvider: false,
  }),
});
mockModule("../../modules/sessions/hooks/use-open-initialization-session.js", {
  useOpenInitializationSession: vi.fn(),
});
mockModule("../../modules/sessions/hooks/use-chat-scroll.js", {
  useChatScroll: () => ({
    messagesRef: { current: null },
    scrollToBottom: vi.fn(),
    loadOlderKeepingScroll: vi.fn(),
    showJump: false,
    historyShown: true,
  }),
});
mockModule("../../modules/sessions/hooks/use-chat-artifact-prompt.js", {
  useChatArtifactPrompt: () => vi.fn(),
});
mockModule("../../modules/sessions/hooks/use-chat-form-prompt.js", {
  useChatFormPrompt: () => vi.fn(),
});
mockModule("../../modules/sessions/hooks/use-curve-bender.js", {
  useCurveBender: () => ({ tryIt: vi.fn() }),
});
mockModule("../../modules/sessions/hooks/use-delete-undelivered.js", {
  useDeleteUndelivered: () => vi.fn(),
});
mockModule("../../modules/sessions/hooks/use-session-template-id.js", {
  useSessionTemplateId: () => undefined,
});
mockModule("../../modules/sessions/hooks/use-app-side-panel-tabs.js", {
  useAppSidePanelTabs: () => ({ tabs: [], active: null, onSelect: vi.fn() }),
});
mockModule("../../modules/sessions/hooks/use-acp-session.js", {
  useAcpSession: () => ({
    resetSession: fake.resetSession,
    resumeSession: fake.resumeSession,
    loadOlderMessages: vi.fn(),
    sendPrompt: fake.sendPrompt,
    rewriteFrom: vi.fn(),
    takeBackPrompt: vi.fn(),
    stopAgent: fake.stopAgent,
    chooseSessionModel: vi.fn(),
    configureSession: vi.fn(),
    busy: fake.busy,
    loadingSession: fake.loadingSession,
    connectionState: fake.connectionState,
    retryChannel: fake.retryChannel,
  }),
});
mockModule("../../modules/agents/hooks/use-agent-reachability.js", {
  useAgentReachability: vi.fn(),
});
mockModule("../../modules/agents/hooks/use-auto-wake-on-open.js", {
  useAutoWakeOnOpen: vi.fn(),
});
mockModule("../../modules/agents/hooks/use-harness-config-watch.js", {
  useHarnessConfigWatch: vi.fn(),
});
mockModule("../../modules/agents/hooks/use-public-agent-fallback.js", {
  usePublicAgentFallback: () => false,
});
mockModule("../../modules/agents/hooks/use-slow-start.js", {
  useSlowStartIds: () => new Set<string>(),
});
mockModule("../../modules/a2ui/hooks/use-a2ui-auto-replies.js", {
  useA2uiAutoReplies: vi.fn(),
});
mockModule("../../modules/files/hooks/use-file-tree.js", {
  useFileTree: () => ({ openFileHandler: vi.fn() }),
});
mockModule("../../modules/processes/hooks/use-processes-enabled.js", {
  useProcessesEnabled: () => false,
});
mockModule("../../modules/processes/hooks/use-processes-live-updates.js", {
  useProcessesLiveUpdates: vi.fn(),
});
mockModule("../../modules/changes/hooks/use-changes-available.js", {
  useChangesAvailable: () => false,
});
mockModule("../../modules/changes/hooks/use-toggle-changes.js", {
  useToggleChanges: () => vi.fn(),
});
mockModule("../../modules/browser/hooks/use-auto-open-browser.js", {
  useOpenBrowser: () => vi.fn(),
});
vi.doMock("../../modules/agents/api/queries.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useIsAgentOperable: () => fake.operable,
  useIsAgentInaccessible: () => false,
  useAgent: () => ({
    id: "a-1",
    name: "Code Guardian",
    state: fake.state,
    disabled: fake.disabled,
    overBudget: false,
    features: { liveUpdates: true },
    access: { role: "owner", editors: [], permissions: [] },
    env: [],
    workspaceFailures: [],
    reclaimReason: null,
    startFailure: null,
    podTerminationReason: null,
    podTerminationCode: null,
    avatar: null,
    templateUpdate: null,
    unsupportedContributionKinds: [],
  }),
  useAgents: () => ({ data: { list: [], shared: [] } }),
  useAgentRunState: () => fake.state,
  useAgentDisplayName: () => "Code Guardian",
}));
mockModule("../../modules/agents/api/skills.js", {
  useSkillsState: () => ({}),
});
mockModule("../../modules/sessions/components/chat-message.js", {
  ChatMessage: (props: { message: { id: string } }) =>
    createElement("div", { "data-message-id": props.message.id }),
});
mockModule("../../modules/sessions/components/rewritable-message.js", {
  RewritableMessage: (props: { children: (actions: unknown) => ReactNode }) =>
    props.children(null),
  RewriteMarker: nullComponent,
});
mockModule("../../modules/agents/api/harness-config.js", {
  useHarnessConfigCurrent: () => ({ data: undefined }),
  useHarnessConfigStatus: () => ({ data: undefined, isPending: false }),
  useResolvedHarnessConfig: () => ({
    values: null,
    origin: "none",
    capturedAt: null,
    hasRun: false,
    modelsPaired: false,
    pending: false,
  }),
});
vi.doMock("../../modules/sessions/api/queries.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAgentSession: () => ({ data: fake.sessionView }),
  seedEmptySessionList: vi.fn(),
  keepFirstSessionPages: vi.fn(),
  useAgentsWithUnreadListedSessions: () => new Set<string>(),
}));
mockModule("../../modules/sessions/api/session-pair.js", {
  useProviderConnections: () => ({
    granted: [],
    owned: [],
    loaded: true,
    failed: false,
  }),
  useHarnessCatalogModels: () => ({ data: [] }),
  useRememberedPair: () => ({ data: null, isPending: false }),
  rememberSessionPair: vi.fn(),
  attachProviderQuietly: vi.fn(),
});
mockModule("../../modules/sessions/api/background-work.js", {
  useSessionBackgroundWork: () => [],
});
mockModule("../../modules/assistants/hooks/use-assistant-greeting.js", {
  useAssistantGreeting: () => fake.greeting,
  useAssistantChat: () =>
    fake.assistantChat || fake.greeting.kind === "greeting",
});
mockModule("../../modules/features/api/queries.js", {
  useFeatures: () => ({ data: {} }),
  useInstallCapabilities: () => ({ data: undefined, isSuccess: false }),
});
mockModule("../../modules/profiles/api/queries.js", {
  useProfiles: () => ({ data: [] }),
});
mockModule("../../modules/telemetry/api/queries.js", {
  useTurns: () => ({ data: undefined }),
});
mockModule("../../modules/spend/api/queries.js", {
  useTurnSpend: () => ({ data: undefined }),
});
mockModule("../../modules/invocations/api/queries.js", {
  useContinuedFrom: () => undefined,
  useDelegationOwners: () => new Map(),
  useOwnerQuestions: () => ({ data: undefined }),
});
mockModule("../../modules/a2ui/api/queries.js", {
  useChatFormPreferences: () => ({ data: undefined }),
});
const anyCall: unknown = new Proxy(function anyCall() {}, {
  get: () => anyCall,
  apply: () => anyCall,
});
mockModule("../../trpc.js", { trpc: anyCall });
mockModule("../../api.js", { api: anyCall });
mockModule("../../query-client.js", {
  queryClient: {
    getQueryData: () => undefined,
    setQueriesData: vi.fn(),
    invalidateQueries: vi.fn(),
    getQueriesData: () => [],
    getQueryCache: () => ({ subscribe: () => () => {} }),
  },
});

const { TooltipProvider } = await import("../../components/ui/tooltip.js");
const tooltipProvider = TooltipProvider as unknown as (props: {
  children: ReactNode;
}) => ReactNode;
const { useStore } = await import("../../store.js");
const { ChatView } = await import("../../modules/sessions/views/chat-view.js");

let root: Root | null = null;
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, gcTime: 0 } },
});

function render(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
  act(() =>
    root!.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(tooltipProvider, { children: createElement(ChatView) }),
      ),
    ),
  );
  return el;
}

function openChat(agentState: string, operable: boolean): HTMLElement {
  fake.state = agentState;
  fake.operable = operable;
  useStore.setState({
    selectedAgent: "a-1",
    sessionId: "s-1",
    sessionMode: SessionMode.Chat,
    messages: [],
    drafts: {},
  });
  return render();
}

function paint(): void {
  act(() =>
    root!.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(tooltipProvider, { children: createElement(ChatView) }),
      ),
    ),
  );
}

function pendingPermission(
  toolCallId: string,
  resolve: (outcome: unknown) => boolean,
  channelOpen = true,
): unknown {
  return {
    toolCallId,
    sessionId: "s-1",
    toolCall: { title: `tool ${toolCallId}` },
    isOpen: () => channelOpen,
    options: [
      { optionId: "allow", name: "Allow once", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ],
    resolve,
  };
}

function allowButton(el: HTMLElement): HTMLButtonElement | undefined {
  return [...el.querySelectorAll("button")].find(
    (b) => b.textContent === "Allow once",
  );
}

function retryButton(el: HTMLElement): HTMLButtonElement | undefined {
  return [...el.querySelectorAll("button")].find(
    (b) => b.textContent === "Retry",
  );
}

function transcriptWithToolCall(): void {
  useStore.setState({
    messages: [
      {
        id: "m-1",
        role: "assistant",
        parts: [{ kind: "tool", toolCallId: "t-1", title: "tool t-1" }],
        streaming: false,
        at: new Date().toISOString(),
      },
    ] as never,
  });
}

const verdictCount = () =>
  (useStore.getState().messages[0]?.parts ?? []).filter(
    (p) => p.kind === "verdict",
  ).length;

const notice = (el: HTMLElement) =>
  el.querySelector("[data-testid='agent-reconnecting-notice']");

const placeholder = (el: HTMLElement) =>
  el.querySelector("textarea")?.getAttribute("placeholder") ?? "";

function newSessionButton(el: HTMLElement): HTMLButtonElement | undefined {
  return [...el.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "New chat",
  );
}

function button(el: HTMLElement, label: string): HTMLButtonElement {
  const found = [...el.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === label,
  );
  if (!found) throw new Error(`no button labelled ${label}`);
  return found;
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  fake.busy = false;
  fake.loadingSession = false;
  fake.disabled = false;
  fake.connectionState = "reconnecting";
  fake.greeting = { kind: "none" };
  fake.assistantChat = false;
  fake.sessionView = undefined;
  useStore.setState({
    pendingPermissions: [],
    sessionError: null,
    harnessForks: false,
  });
  vi.clearAllMocks();
});

function openNewChat(): HTMLElement {
  fake.state = "running";
  fake.operable = true;
  fake.connectionState = "live";
  useStore.setState({
    selectedAgent: "a-1",
    sessionId: null,
    sessionMode: SessionMode.Chat,
    messages: [],
    drafts: {},
    queuedPrompts: [],
  });
  return render();
}

function greetingCopy() {
  return {
    assistantName: "Dammy",
    opening: "Hi Jenna! I'm Dammy, your personal DAM agent.",
    learn: "I learn how you work, one task at a time.",
    ideas: [
      {
        label: "Artifact",
        text: "Make my next PowerPoint deck the way I make them",
      },
      {
        label: "Skill",
        text: "Learn how my team writes tickets, then take it over",
      },
    ],
    placeholder: "Message Dammy",
  };
}

// TEST_SCENARIO: an assistant whose chat has never had a session opens on its greeting — not on the empty page with a big avatar — and the composer hints one of the tasks it offers.
it("opens an unused assistant's chat on its greeting", () => {
  fake.greeting = { kind: "greeting", copy: greetingCopy() };
  const el = openNewChat();
  expect(el.querySelector('[data-testid="assistant-greeting"]')).not.toBeNull();
  expect(el.textContent).not.toContain("Send a message to begin.");
  expect(placeholder(el)).toBe("Message Dammy");
});

// TEST_SCENARIO: the header always offers the outlined "New chat" button, labelled as the design draws it, so the header keeps its balance; on a new, empty chat a press starts nothing and puts the cursor in the composer, as the design's New chat flow does.
it("always shows New chat, which focuses the composer of an empty chat", async () => {
  const el = openNewChat();
  const button = newSessionButton(el);
  expect(button?.textContent).toBe("New chat");

  act(() => button!.click());
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(el.querySelector("textarea")),
  );
  expect(useStore.getState().messages).toHaveLength(0);

  act(() =>
    useStore.setState({
      messages: [
        { id: "m-1", role: "assistant", parts: [], streaming: false },
      ] as never,
    }),
  );
  paint();
  expect(newSessionButton(el)?.textContent).toBe("New chat");
});

// TEST_SCENARIO: a click on one of its pills puts that idea's text in the composer of this chat — never the label the pill is headed with — and sends nothing, so no turn runs before the person acts.
it("fills the composer from a greeting pill without sending", () => {
  fake.greeting = { kind: "greeting", copy: greetingCopy() };
  const el = openNewChat();
  const task = [...el.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Make my next PowerPoint deck"),
  );
  expect(task).toBeDefined();
  act(() => task!.click());
  expect(useStore.getState().drafts["a-1:~new"]?.text).toBe(
    "Make my next PowerPoint deck the way I make them",
  );
  expect(fake.sendPrompt).not.toHaveBeenCalled();
});

const tryRow = (el: HTMLElement) =>
  el.querySelector<HTMLElement>('[data-testid="try-something-new"]');

const buttonWithText = (el: HTMLElement, text: string) =>
  [...el.querySelectorAll("button")].find((b) => b.textContent?.includes(text));

// TEST_SCENARIO: the greeting holds the ideas itself, so the "Try something new" row stays out of the chat until the greeting is gone.
it("keeps Try something new out of the greeting", () => {
  fake.greeting = { kind: "greeting", copy: greetingCopy() };
  const el = openNewChat();
  expect(tryRow(el)).toBeNull();
});

// TEST_SCENARIO: a later new chat of the assistant has the ideas in a collapsed "Try something new" row above the composer, not under the cards for opening a new session elsewhere; opened, it shows three ideas and "Show all", which hands keyboard focus to the first idea it reveals, and a pick fills the composer without sending.
it("offers the assistant's ideas in a collapsed row on a later new chat", () => {
  fake.assistantChat = true;
  const el = openNewChat();
  const row = tryRow(el)!;
  expect(row).not.toBeNull();
  expect(
    el.querySelector('[data-testid="new-session-launcher"]')?.textContent,
  ).not.toContain("Make my next PowerPoint deck");
  expect(buttonWithText(row, "Make my next PowerPoint deck")).toBeUndefined();

  act(() => buttonWithText(row, "Try something new")!.click());
  expect(
    buttonWithText(row, "Learn how my team writes tickets"),
  ).toBeUndefined();
  act(() => buttonWithText(row, "Show all 5")!.click());
  expect(document.activeElement?.textContent).toContain(
    "Learn how my team writes tickets",
  );

  act(() => buttonWithText(row, "Make my next PowerPoint deck")!.click());
  expect(useStore.getState().drafts["a-1:~new"]?.text).toBe(
    "Make my next PowerPoint deck the way I make them",
  );
  expect(fake.sendPrompt).not.toHaveBeenCalled();
});

// TEST_SCENARIO: a chat that started from an idea keeps the row above the composer during the conversation, without the idea it started from.
it("leaves the idea the chat started from out of the row", () => {
  fake.assistantChat = true;
  const el = openNewChat();
  act(() =>
    useStore.setState({
      messages: [
        {
          id: "m-1",
          role: "user",
          parts: [
            {
              kind: "text",
              text: "Make my next PowerPoint deck the way I make them",
            },
          ],
          streaming: false,
        },
      ] as never,
    }),
  );
  paint();
  const row = tryRow(el)!;
  act(() => buttonWithText(row, "Try something new")!.click());
  expect(buttonWithText(row, "Make my next PowerPoint deck")).toBeUndefined();
  expect(buttonWithText(row, "Show all 4")).toBeDefined();
});

// TEST_SCENARIO: while the greeting's own answers are still on their way the chat shows neither it nor the empty page, so neither flashes and is taken back a moment later.
it("shows a blank page while it is unknown whether to greet", () => {
  fake.greeting = { kind: "loading" };
  const el = openNewChat();
  expect(el.querySelector('[data-testid="assistant-greeting"]')).toBeNull();
  expect(el.textContent).not.toContain("Send a message to begin.");
});

// TEST_SCENARIO: the Agent runs and its connection drops; the chat, its composer and the notice stay, the composer still takes typing, and the takeover does not appear.
it("keeps a running Agent's chat while it reconnects", () => {
  const el = openChat("running", false);
  expect(notice(el)).not.toBeNull();
  expect(el.querySelector("textarea")?.disabled).toBe(false);
  expect(el.querySelector("textarea")?.readOnly).toBe(false);
  expect(el.textContent).not.toContain("Restart agent");
});

// TEST_SCENARIO: a conversation the agent still holds that would not load used to be a dead end with no action; it offers Retry, and one that is gone for good offers none, since trying again cannot bring it back.
it("offers Retry on a conversation that would not load", () => {
  fake.connectionState = "live";
  useStore.setState({ sessionError: { sessionId: "s-1", kind: "other" } });
  const el = openChat("running", true);
  const retry = [...el.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Retry"),
  );
  expect(retry).toBeDefined();
  act(() => retry!.click());
  expect(fake.resumeSession).toHaveBeenCalledWith("s-1");

  fake.loadingSession = false;
  useStore.setState({
    sessionError: { sessionId: "s-1", kind: "unavailable" },
  });
  paint();
  expect(el.textContent).toContain("Can't open this conversation");
  expect(
    [...el.querySelectorAll("button")].some((b) =>
      b.textContent?.includes("Retry"),
    ),
  ).toBe(false);
});

// TEST_SCENARIO: a disabled agent has one screen: a session of it, opened from a list or left open when it was disabled, gives way to its empty chat, since a session reads from the stopped machine; an enabled agent keeps its session.
it("closes a disabled agent's session for its disabled screen", () => {
  fake.disabled = true;
  fake.loadingSession = true;
  const el = openChat("hibernated", false);
  expect(fake.resetSession).toHaveBeenCalled();
  expect(el.querySelector("textarea")).toBeNull();

  act(() => root?.unmount());
  root = null;
  fake.resetSession.mockClear();
  fake.disabled = false;
  openChat("running", true);
  expect(fake.resetSession).not.toHaveBeenCalled();
});

// TEST_SCENARIO: a chat opening on a conversation that is still loading, as when a sleeping agent wakes, says the message waits for it, the way a connecting chat does.
it("says a message waits for the conversation to load", () => {
  fake.connectionState = "live";
  fake.loadingSession = true;
  const el = openChat("running", true);
  expect(placeholder(el)).toContain("your message sends once it opens");
});

// TEST_SCENARIO: the Agent answers again; the notice and the send gate are gone.
it("drops the notice when the Agent answers", () => {
  fake.connectionState = "live";
  const el = openChat("running", true);
  expect(notice(el)).toBeNull();
  expect(placeholder(el)).toBe("Message…");
});

// TEST_SCENARIO: an Agent falling asleep keeps its chat; one stopped for idleness whose wake did not start, as when the wake call failed, gets the takeover that says it isn't running and starts it, with no sleep wording; an Agent in error gets the takeover with its Restart action.
it("takes over only an Agent with no chat to keep", () => {
  const falling = openChat("hibernating", false);
  expect(falling.textContent).not.toContain("Start agent");
  expect(falling.querySelector("textarea")).not.toBeNull();
  const idle = openChat("hibernated", false);
  expect(idle.textContent).toContain("The agent isn't running.");
  expect(idle.textContent).toContain("Start agent");
  expect(idle.textContent).not.toMatch(/sleep|Sleeping/i);
  const failed = openChat("error", false);
  expect(notice(failed)).toBeNull();
  expect(failed.textContent).toContain("The agent hit an error");
  expect(failed.textContent).toContain("Restart agent");
});

// TEST_SCENARIO: a send typed during a reconnect stays in the draft and never reaches the Agent, so a Stop can never finalize a bubble whose message still goes out.
it("refuses a send while the Agent reconnects", () => {
  const el = openChat("running", false);
  act(() =>
    useStore.setState({
      drafts: { "a-1:s-1": { text: "hello", attachments: [] } },
    }),
  );
  const send = button(el, "Send");
  expect(send.disabled).toBe(true);
  act(() => send.click());
  expect(fake.sendPrompt).not.toHaveBeenCalled();
  expect(useStore.getState().drafts["a-1:s-1"]?.text).toBe("hello");
});

// TEST_SCENARIO: the control case, the same chat while the Agent answers, sends the message.
it("sends when the Agent answers", () => {
  fake.connectionState = "live";
  const el = openChat("running", true);
  act(() =>
    useStore.setState({
      drafts: { "a-1:s-1": { text: "hello", attachments: [] } },
    }),
  );
  act(() => button(el, "Send").click());
  expect(fake.sendPrompt).toHaveBeenCalledTimes(1);
});

// TEST_SCENARIO: Stop on a reconnecting channel cannot cancel a turn, so it is disabled rather than finalizing a reply that would keep running.
it("refuses a stop while the Agent reconnects", () => {
  fake.busy = true;
  const el = openChat("running", false);
  expect(button(el, "Stop").disabled).toBe(true);
});

// TEST_SCENARIO: the Agent answers but its channel is not live yet, so the chat refuses the actions that need that channel; the gates follow the channel, not whether the Agent is reachable.
it("blocks the chat while the channel is not live", () => {
  const el = openChat("running", true);
  act(() =>
    useStore.setState({
      drafts: { "a-1:s-1": { text: "hello", attachments: [] } },
    }),
  );
  expect(button(el, "Send").disabled).toBe(true);
  fake.busy = true;
  paint();
  expect(button(el, "Stop").disabled).toBe(true);
  expect(notice(el)).not.toBeNull();
  expect(el.textContent).toContain(
    "Reconnecting to this agent — your message stays in the draft.",
  );
});

// TEST_SCENARIO: a chat opening for the first time waits for its channel to open; that is not a drop, so it reads as connecting, never as reconnecting, and a send typed meanwhile is held until the channel is live instead of refused.
it("waits for a first connection without a reconnect notice", () => {
  fake.connectionState = "idle";
  const el = openChat("running", true);
  act(() =>
    useStore.setState({
      drafts: { "a-1:s-1": { text: "hello", attachments: [] } },
    }),
  );
  expect(notice(el)?.textContent).toContain("Connecting to Code Guardian");
  expect(notice(el)?.textContent).not.toContain("Reconnecting");
  expect(button(el, "Send").disabled).toBe(false);
  act(() => button(el, "Send").click());
  expect(fake.sendPrompt).not.toHaveBeenCalled();
  expect(el.textContent).toContain(
    "Sending as soon as this conversation opens",
  );
  expect(placeholder(el)).not.toContain("Reconnecting");
});

// TEST_SCENARIO: a channel that never opens would leave the chat blocked with nothing to do, so the notice offers a retry that reopens it.
it("offers a retry when the channel does not open", () => {
  fake.connectionState = "idle";
  const el = openChat("running", true);
  expect(retryButton(el)).toBeDefined();
  act(() => retryButton(el)?.click());
  expect(fake.retryChannel).toHaveBeenCalledTimes(1);
});

// TEST_SCENARIO: an open already in flight owns the channel, so a retry would start a second one; while it runs there is no retry to click, and the chat shows no banner for what is an ordinary open.
it("offers no retry while an open is in flight", () => {
  fake.connectionState = "idle";
  fake.loadingSession = true;
  const el = openChat("running", true);
  expect(notice(el)).toBeNull();
  expect(retryButton(el)).toBeUndefined();
});

// TEST_SCENARIO: an open in flight is an ordinary switch between Sessions, so the header says Connecting, the Agent named in its title, only once the open takes longer than 400 ms; a quick open shows nothing.
it("says Connecting in the header only once an open takes 400 ms", () => {
  vi.useFakeTimers();
  try {
    fake.connectionState = "idle";
    fake.loadingSession = true;
    const el = openChat("running", true);
    const badge = () =>
      el.querySelector<HTMLElement>('[data-testid="agent-channel-badge"]');
    expect(badge()).toBeNull();
    act(() => vi.advanceTimersByTime(399));
    expect(badge()).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(badge()?.textContent).toBe("Connecting");
    expect(badge()?.dataset.state).toBe("connecting");
    expect(badge()?.getAttribute("role")).toBe("status");
    expect(badge()?.title).toBe("Connecting to Code Guardian…");
  } finally {
    vi.useRealTimers();
  }
});

// TEST_SCENARIO: a dropped channel is the floating banner's, with its Retry, so the header adds no badge saying the same beside it.
it("leaves a drop to the banner alone", () => {
  fake.connectionState = "reconnecting";
  const el = openChat("running", true);
  expect(notice(el)).not.toBeNull();
  expect(el.querySelector('[data-testid="agent-channel-badge"]')).toBeNull();
});

// TEST_SCENARIO: when a Session's load answers, rewriting becomes available for its prompts; a prompt already on screen keeps its element, since Safari lays a thread whose messages were rebuilt in place out shorter for a moment and cuts the scroll position, which reads as a jump up.
it("keeps a prompt's element when rewriting becomes available", () => {
  fake.connectionState = "live";
  fake.sessionView = { mode: SessionMode.Chat, type: SessionType.Regular };
  const el = openChat("running", true);
  act(() =>
    useStore.setState({
      messages: [
        {
          id: "p-1",
          role: "user",
          parts: [{ kind: "text", text: "hello" }],
          streaming: false,
        },
        {
          id: "r-1",
          role: "assistant",
          parts: [{ kind: "text", text: "hi" }],
          streaming: false,
        },
      ],
    }),
  );
  const prompt = el.querySelector('[data-message-id="p-1"]');
  expect(prompt).not.toBeNull();
  act(() => useStore.setState({ harnessForks: true }));
  expect(el.querySelector('[data-message-id="p-1"]')).toBe(prompt);
});

// TEST_SCENARIO: a recovery whose session reload fails leaves the chat on the reloading state with nothing running, so the retry must be there again.
it("offers a retry after a failed reload", () => {
  fake.connectionState = "reloading";
  const el = openChat("running", true);
  expect(retryButton(el)).toBeDefined();
  act(() => retryButton(el)?.click());
  expect(fake.retryChannel).toHaveBeenCalledTimes(1);
});

// TEST_SCENARIO: a new chat of an Agent that cannot be reached holds its prompt until the Agent answers, and a Stop could not cancel it; the send waits in the draft and goes out once the Agent answers.
it("holds a new chat's send until its Agent answers", () => {
  fake.connectionState = "idle";
  fake.operable = false;
  const el = openChat("running", false);
  act(() => useStore.setState({ sessionId: null }));
  act(() =>
    useStore.setState({
      drafts: { "a-1:~new": { text: "hello", attachments: [] } },
    }),
  );
  paint();
  expect(button(el, "Send").disabled).toBe(false);
  act(() => button(el, "Send").click());
  expect(fake.sendPrompt).not.toHaveBeenCalled();
  expect(el.textContent).toContain(
    "Sending as soon as this conversation opens",
  );

  fake.operable = true;
  paint();
  expect(fake.sendPrompt).toHaveBeenCalledTimes(1);
});

// TEST_SCENARIO: a terminal session does not ride the chat's ACP channel, so a terminal of a running Agent is not blocked and reads no connection state.
it("leaves a terminal session out of the channel gate", () => {
  fake.connectionState = "idle";
  const el = openChat("running", true);
  act(() => useStore.setState({ sessionMode: SessionMode.Terminal }));
  paint();
  expect(notice(el)).toBeNull();
  expect(el.textContent).not.toContain("Connecting to");
  expect(el.textContent).not.toContain("Reconnecting to");
});

// TEST_SCENARIO: a permission answer during a reconnect cannot reach the Agent, so the buttons are disabled and the card says why instead of showing a verdict that did not arrive.
it("refuses a permission answer while the Agent reconnects", () => {
  const resolve = vi.fn(() => true);
  useStore.setState({
    pendingPermissions: [pendingPermission("t-1", resolve)] as never,
  });
  const el = openChat("running", false);
  const allow = allowButton(el);
  expect(allow?.disabled).toBe(true);
  act(() => allow?.click());
  expect(resolve).not.toHaveBeenCalled();
  expect(el.textContent).toContain("answer again once it is back");
});

// TEST_SCENARIO: the channel reloads its session before the runtime reissues the request, so an answer waits for a live channel; the request from the closed channel is dropped when the channel is live, and the reissued one answers.
it("waits for the reissued request before it answers", () => {
  const stale = vi.fn(() => true);
  useStore.setState({
    pendingPermissions: [pendingPermission("t-1", stale, false)] as never,
  });
  fake.connectionState = "reloading";
  const el = openChat("running", true);
  transcriptWithToolCall();

  expect(allowButton(el)?.disabled).toBe(true);
  act(() => allowButton(el)?.click());
  expect(stale).not.toHaveBeenCalled();

  fake.connectionState = "live";
  paint();
  expect(allowButton(el)).toBeUndefined();
  expect(useStore.getState().pendingPermissions).toHaveLength(0);

  const rebound = vi.fn(() => true);
  act(() =>
    useStore.setState({
      pendingPermissions: [pendingPermission("t-1", rebound)] as never,
    }),
  );
  expect(allowButton(el)?.disabled).toBe(false);
  act(() => allowButton(el)?.click());
  expect(rebound).toHaveBeenCalledTimes(1);
  expect(verdictCount()).toBe(1);
  expect(useStore.getState().pendingPermissions).toHaveLength(0);
});

// TEST_SCENARIO: a request ends while this viewer is disconnected, so the runtime never reissues it; the recovered live chat drops the card from the closed channel instead of leaving the composer blocked, and a message can be sent again.
it("drops a request that ended while the channel was down", () => {
  const stale = vi.fn(() => true);
  useStore.setState({
    pendingPermissions: [pendingPermission("t-1", stale, false)] as never,
  });
  fake.connectionState = "reconnecting";
  const el = openChat("running", false);
  expect(allowButton(el)).not.toBeUndefined();
  expect(el.querySelector("textarea")).toBeNull();

  fake.connectionState = "live";
  fake.operable = true;
  paint();

  expect(allowButton(el)).toBeUndefined();
  expect(useStore.getState().pendingPermissions).toHaveLength(0);
  act(() =>
    useStore.setState({
      drafts: { "a-1:s-1": { text: "hello", attachments: [] } },
    }),
  );
  expect(button(el, "Send").disabled).toBe(false);
  act(() => button(el, "Send").click());
  expect(fake.sendPrompt).toHaveBeenCalledTimes(1);
  expect(stale).not.toHaveBeenCalled();
});

// TEST_SCENARIO: the control case, a request the runtime still holds is reissued on the live channel, so the recovery keeps it and it stays answerable.
it("keeps a reissued request through the recovery", () => {
  const reissued = vi.fn(() => true);
  useStore.setState({
    pendingPermissions: [pendingPermission("t-1", reissued)] as never,
  });
  fake.connectionState = "reconnecting";
  const el = openChat("running", false);

  fake.connectionState = "live";
  fake.operable = true;
  paint();

  expect(useStore.getState().pendingPermissions).toHaveLength(1);
  expect(allowButton(el)?.disabled).toBe(false);
  act(() => allowButton(el)?.click());
  expect(reissued).toHaveBeenCalledTimes(1);
});

// TEST_SCENARIO: the control case, the same card on a live channel answers the request and records its verdict.
it("answers a permission on a live channel", () => {
  const resolve = vi.fn(() => true);
  useStore.setState({
    pendingPermissions: [pendingPermission("t-1", resolve)] as never,
  });
  fake.connectionState = "live";
  const el = openChat("running", true);
  transcriptWithToolCall();
  const allow = allowButton(el);
  expect(allow?.disabled).toBe(false);
  act(() => allow?.click());
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(verdictCount()).toBe(1);
  expect(useStore.getState().pendingPermissions).toHaveLength(0);
});

// TEST_SCENARIO: Deny all waits on its confirmation; a disconnect during that wait must stop it, whatever the render it started from, leaving every card pending and no false verdict.
it("stops Deny all at the first answer after a disconnect", async () => {
  const first = vi.fn(() => true);
  const second = vi.fn(() => true);
  useStore.setState({
    pendingPermissions: [
      pendingPermission("t-1", first),
      pendingPermission("t-2", second),
    ] as never,
  });
  let confirm: ((ok: boolean) => void) | undefined;
  useStore.setState({
    showConfirm: () =>
      new Promise<boolean>((res) => {
        confirm = res;
      }),
  } as never);
  fake.connectionState = "live";
  const el = openChat("running", true);
  transcriptWithToolCall();

  const denyAll = [...el.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Deny all"),
  );
  if (!denyAll)
    throw new Error(
      `buttons: ${[...el.querySelectorAll("button")].map((b) => JSON.stringify(b.textContent)).join(", ")}`,
    );
  expect(denyAll.disabled).toBe(false);
  act(() => denyAll.click());

  fake.connectionState = "reconnecting";
  paint();
  await act(async () => confirm?.(true));

  expect(first).not.toHaveBeenCalled();
  expect(second).not.toHaveBeenCalled();
  expect(useStore.getState().pendingPermissions).toHaveLength(2);
  expect(verdictCount()).toBe(0);
});

// TEST_SCENARIO: the control case, Deny all with the channel still live denies every card it named.
it("denies all on a live channel", async () => {
  const first = vi.fn(() => true);
  const second = vi.fn(() => true);
  useStore.setState({
    pendingPermissions: [
      pendingPermission("t-1", first),
      pendingPermission("t-2", second),
    ] as never,
  });
  useStore.setState({
    showConfirm: async () => true,
  } as never);
  fake.connectionState = "live";
  const el = openChat("running", true);
  transcriptWithToolCall();

  const denyAll = [...el.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Deny all"),
  );
  await act(async () => denyAll?.click());

  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(1);
  expect(useStore.getState().pendingPermissions).toHaveLength(0);
});
