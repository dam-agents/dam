# Each agent's chat remembers its panels

> Working plan — temporary, committed on the feature branch. Deleted once the feature ships.

**Issues:** <https://github.com/dam-agents/dam/issues/6719>, <https://github.com/dam-agents/dam/issues/6954>

## Goal

A new user's first chat shows just the conversation (#6719), and each agent's chat looks the way the person left it (#6954).
The person sees the same panels when they switch back to an agent and after they reload the page.
An agent whose panels the person has never opened shows only the conversation.
Opening a panel for one agent does not change the chats of other agents.

#6719's original ask, that Files and Artifacts start closed, shipped with #6509 (v0.3.1).
`chat-sections-closed-by-default.test.ts` covers it.
This feature keeps that default and makes it per agent.
Without this change, one person who opens Files for one agent opens it for all agents.

## Today

- **Files**, **Artifacts** and the phone's **Processes section** are each one flag in the store.
  Each flag is persisted in one global `localStorage` key (`platform-files-open`, `platform-artifacts-open`, `platform-processes-open`) through `lib/persisted-prefs.ts`.
  These flags are in `modules/files/store.ts`, `modules/artifacts/store.ts` and `modules/processes/store.ts`.
  `sessions/hooks/use-chat-sections.ts` reads them for the sections column (`classic-chat-layout.tsx`) and the agent menu (`chat-view.tsx` → `toggleSection`).
- The **dock** (`sessions/store/side-panel.ts`, type in `sessions/lib/dock.ts`) holds one item at a time: `browser`, `changes`, `processes` (agent-level panels, each carries `agentId`) or `file`, `artifact`, `process-output`, `delegation` (one item each).
  It is in memory only. `resetChatContext` (`sessions/store/sessions.ts`) sets it to `null`.
  `resetChatContext` runs on every way into or out of a chat: `leaveChatContext` (used by `selectAgent`, `openAgentSession`, `goBack` and others) and `applyRoute` in `platform/hooks/use-browser-history.ts` (first load, back and forward).
  Within one chat, a switch of session goes through `resumeSession` and keeps the dock.
- Opening any of these panels does not wake an agent.
  The chat already wakes the agent when it is shown, and the panels' queries wait for `useIsAgentOperable`.

## Approach

One persisted map, the **agent panels**, holds the state per agent:

```ts
// key: "platform-agent-panels"
type AgentPanels = {
  files?: boolean; // section open; missing = false
  artifacts?: boolean; // section open; missing = false
  processesSection?: boolean; // phone Processes section; missing = true (today's default)
  dock?: "browser" | "changes" | "processes"; // agent-level dock left showing
};
type AgentPanelsMap = Record<string /* agentId */, AgentPanels>;
```

- A pure module `packages/ui/src/modules/sessions/lib/agent-panels.ts` owns the key, its parse and its write.
  Use `safeGetItem`/`safeSetItem` from `lib/safe-storage.ts` and take a `KeyValueStore` argument, as `persisted-prefs.ts` does.
  A value that cannot be parsed reads as `{}`.
  The module also deletes the three old global keys once, when the store is created.
- The store keeps the map in memory: `agentPanels: AgentPanelsMap`.
  Every write updates the map in the store and in `localStorage` at the same time.
- The section flags become derived values: the selected agent's entry, or the default when the entry is missing.
  No component reads a global flag after this change.
- When the person deletes or leaves an agent, the entry for that agent is removed, in the same `onSuccess` that calls `clearAgentDrafts` (`agents/api/mutations.ts`).
- Slice 02 records the agent-level dock in the same map and restores it after every `resetChatContext` that enters a chat.

The state is local to the browser, for each person and each agent.
It does not follow the person to another browser.
Architecture pages: [chat-view](../../architecture/chat-view.md) (sections, agent menu), [browser-panel](../../architecture/browser-panel.md), [agent-changes](../../architecture/agent-changes.md), [agent-processes](../../architecture/agent-processes.md).

## Sub-issues

| #     | Title                                                        | Scope                                                                                                                                                                     | Depends on |
| ----- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 01 ✅ | Files, Artifacts and the phone's Processes section per agent | Agent-panels map and storage module, delete the old keys, per-agent section state and setters, callers act on the selected agent, prune on delete or leave, chat-view doc | —          |
| 02    | Browser, Git Changes and Processes docks per agent           | Record the agent-level dock in the map, restore it on each way into a chat, other items clear the record, docs                                                            | 01         |

## Conventions & glossary

- **Agent panels**: the per-agent map above. One `localStorage` key, `platform-agent-panels`.
- **Section**: Files, Artifacts or the phone's Processes section. These are in the sections column beside the conversation, or in the phone's sections screen.
- **Dock**: the single slot beside the conversation. The **agent-level docks** are `browser`, `changes` and `processes`; they are remembered. The **item docks** are `file`, `artifact`, `process-output` and `delegation`; they are never remembered.
- Apply `/react-ui-engineering` (all code is in `packages/ui`).
- Do not author new tests. Update existing tests that this change breaks, for example `chat-sections-closed-by-default.test.ts`, which sets the global flags and keys directly.
  Run `mise run //packages/ui:test` and `mise run check`.
  Also run `check:format` and `check:lint` explicitly.

## Whole-feature smoke test

On the local cluster, with the branch installed and the UI service worker cleared:

1. Open the chat of agent A. Open Files from the agent menu.
2. Open the chat of agent B. Files is closed. Open the browser (agent menu → _Browser_).
3. Go back to A. Files is open and the browser is not. Go to B. The browser is open and Files is closed.
4. Reload the page on B. The browser is open again. Go to A. Files is open.
5. On B, open Git Changes (when B has a repository), switch to A and back. Git Changes is shown.
6. On A, open a file from the tree. Switch to B and back. Files is open, and no file is docked.
7. Create or open agent C. The chat shows only the conversation.
8. Delete C. In devtools, `localStorage["platform-agent-panels"]` has no entry for C.
   `platform-files-open`, `platform-artifacts-open` and `platform-processes-open` are gone.

## Delivery

Each sub-issue is one atomic commit.
The whole feature lands as a single PR that closes #6719 and #6954.
