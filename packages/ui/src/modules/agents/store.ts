import type { SessionMode } from "api-server-api";
import type { StateCreator } from "zustand";

import type { PlatformStore } from "../../store.js";
import type { AgentView } from "../../types.js";
import { routeToPath } from "../platform/lib/routes.js";

interface RestartingEntry {
  seenNonRunning: boolean;
  clickedAt: number;
  parkedAtClick: boolean;
}

export interface AgentsSlice {
  selectedAgent: string | null;
  restartingAgents: Map<string, RestartingEntry>;
  setRestartingAgent: (id: string, entry: RestartingEntry) => void;
  clearRestartingAgent: (id: string) => void;
  setRestartingAgents: (map: Map<string, RestartingEntry>) => void;
  startingSince: Map<string, number>;
  setStartingSince: (map: Map<string, number>) => void;
  unreachableAgents: ReadonlySet<string>;
  markAgentUnreachable: (id: string) => void;
  clearAgentUnreachable: (id: string) => void;
  assistantLandingSpent: boolean;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the landing was released by the onboarding reset, which is the one ask that lands a person in the assistant's chat whatever else they own. */
  assistantLandingAfterReset: boolean;
  spendAssistantLanding: () => void;
  /* UNIT_BOUNDARY_DESCRIPTION: starts the one-time landing over, so the reset of a person's onboarding goes through the same first-open path a new person does. */
  releaseAssistantLanding: () => void;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the welcome is open over the assistant's chat in this page load. Only the landing opens it; the assistant's record decides whether a later landing opens it again. */
  assistantWelcomeOpen: boolean;
  openAssistantWelcome: () => void;
  closeAssistantWelcome: () => void;
  departedAgents: ReadonlyMap<string, string>;
  markAgentDeparted: (id: string, notice: string) => void;
  selectAgent: (id: string) => void;
  openAgentSession: (
    agentId: string,
    sessionId: string,
    mode?: SessionMode,
    fresh?: boolean,
  ) => void;
  goBack: () => void;
}

export const createAgentsSlice: StateCreator<
  PlatformStore,
  [],
  [],
  AgentsSlice
> = (set, get) => ({
  selectedAgent: null,
  restartingAgents: new Map(),

  setRestartingAgent: (id, entry) =>
    set((s) => {
      const next = new Map(s.restartingAgents);
      next.set(id, entry);
      return { restartingAgents: next };
    }),
  clearRestartingAgent: (id) =>
    set((s) => {
      const next = new Map(s.restartingAgents);
      next.delete(id);
      return { restartingAgents: next };
    }),
  setRestartingAgents: (map) => set({ restartingAgents: map }),

  startingSince: new Map(),
  setStartingSince: (map) => set({ startingSince: map }),

  unreachableAgents: new Set(),
  markAgentUnreachable: (id) =>
    set((s) => {
      if (s.unreachableAgents.has(id)) return {};
      const next = new Set(s.unreachableAgents);
      next.add(id);
      return { unreachableAgents: next };
    }),
  clearAgentUnreachable: (id) =>
    set((s) => {
      if (!s.unreachableAgents.has(id)) return {};
      const next = new Set(s.unreachableAgents);
      next.delete(id);
      return { unreachableAgents: next };
    }),

  departedAgents: new Map(),
  assistantLandingSpent: false,
  assistantLandingAfterReset: false,
  spendAssistantLanding: () =>
    set({ assistantLandingSpent: true, assistantLandingAfterReset: false }),
  releaseAssistantLanding: () =>
    set({ assistantLandingSpent: false, assistantLandingAfterReset: true }),
  assistantWelcomeOpen: false,
  openAssistantWelcome: () => set({ assistantWelcomeOpen: true }),
  closeAssistantWelcome: () => set({ assistantWelcomeOpen: false }),
  markAgentDeparted: (id, notice) =>
    set((s) => {
      if (s.departedAgents.has(id)) return {};
      const next = new Map(s.departedAgents);
      next.set(id, notice);
      return { departedAgents: next };
    }),

  selectAgent: (id) =>
    get().leaveChatContext(() => {
      history.pushState(null, "", routeToPath({ view: "chat", agent: id }));
      set({
        selectedAgent: id,
        view: "chat",
        mobileScreen: "chat",
      });
    }),

  openAgentSession: (agentId, sessionId, mode, fresh = false) =>
    get().leaveChatContext(() => {
      history.pushState(
        null,
        "",
        routeToPath({ view: "chat", agent: agentId, session: sessionId }),
      );
      set({
        selectedAgent: agentId,
        view: "chat",
        mobileScreen: "chat",
        pendingResumeSessionId: sessionId,
        pendingResumeSessionMode: mode ?? null,
        pendingResumeFresh: fresh,
      });
    }),

  goBack: () =>
    get().leaveChatContext(() => {
      history.pushState(null, "", routeToPath({ view: "home" }));
      set({ selectedAgent: null, view: "home" });
    }),
});

const RESTART_DISPLAY_TTL_MS = 120_000;

export function transitionRestartingAgents(
  current: Map<string, RestartingEntry>,
  agents: readonly AgentView[],
  now: number = Date.now(),
): Map<string, RestartingEntry> {
  if (current.size === 0) return current;
  const byId = new Map(agents.map((a) => [a.id, a]));
  const next = new Map<string, RestartingEntry>();
  for (const [id, entry] of current) {
    const agent = byId.get(id);
    if (!agent) continue;
    if (now - entry.clickedAt >= RESTART_DISPLAY_TTL_MS) continue;
    if (agent.state === "error") continue;
    if (agent.overBudget) continue;
    if (agent.state !== "running") {
      next.set(id, { ...entry, seenNonRunning: true });
    } else if (!entry.seenNonRunning) {
      next.set(id, entry);
    }
  }
  return next;
}

export function transitionStartingSince(
  current: Map<string, number>,
  agents: readonly AgentView[],
  now: number = Date.now(),
): Map<string, number> {
  const next = new Map<string, number>();
  for (const a of agents)
    if (a.state === "starting") next.set(a.id, current.get(a.id) ?? now);
  const same =
    next.size === current.size &&
    [...next].every(([id, since]) => current.get(id) === since);
  return same ? current : next;
}
