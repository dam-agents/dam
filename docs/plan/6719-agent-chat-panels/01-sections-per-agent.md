# 01 — Files, Artifacts and the phone's Processes section per agent

**Part of:** Each agent's chat remembers its panels — see [README](./README.md)

## Context

The Files and Artifacts sections, and the phone's Processes section, are global flags persisted in global `localStorage` keys.
Because of this, one choice applies to every agent.
This slice adds the agent-panels map and its storage.
It moves the three flags into the map, keyed by agent id, so every agent starts with its own defaults: Files and Artifacts closed, the phone's Processes section open.

## Implementation plan

Apply `/react-ui-engineering` while implementing.

1. **Storage module**: create `packages/ui/src/modules/sessions/lib/agent-panels.ts`. It contains:
   - The types `AgentPanels` and `AgentPanelsMap`, as in the README. `dock` is in the type now; slice 02 writes it.
   - `AGENT_PANELS_STORAGE_KEY = "platform-agent-panels"`.
   - `readAgentPanels(store = browserStorage): AgentPanelsMap`. It parses the JSON and keeps only object entries with known fields of the correct type. On any error it returns `{}`.
   - `writeAgentPanels(map, store = browserStorage)`.
   - `dropLegacyPanelKeys(store = browserStorage)`. It removes `platform-files-open`, `platform-artifacts-open` and `platform-processes-open`. If `safe-storage.ts` has no `safeRemoveItem`, add one beside `safeGetItem`/`safeSetItem`.
   - Pure helpers that callers and tests use:
     - `sectionOpen(map, agentId, id: "files" | "artifacts" | "processesSection"): boolean`. It applies the defaults (false, false, true).
     - `withAgentPanels(map, agentId, patch): AgentPanelsMap`. It returns a new map.
     - `withoutAgent(map, agentId)`.
2. **Store slice**: create `packages/ui/src/modules/sessions/store/agent-panels.ts`, an `AgentPanelsSlice`:
   - State: `agentPanels: AgentPanelsMap`. The initial value is `readAgentPanels()`, read after `dropLegacyPanelKeys()`.
   - Actions:
     - `setAgentSection(agentId, id, open)`.
     - `forgetAgentPanels(agentId)`.
   - Each action writes through `writeAgentPanels`.
   - Register the slice in `packages/ui/src/store.ts`, in the `PlatformStore` type and in `create`.
3. **Remove the global flags**:
   - Delete these from their slices, with their storage constants and imports:
     - `filesSectionOpen` and `setFilesSectionOpen` from `modules/files/store.ts`
     - `artifactsSectionOpen` and `setArtifactsSectionOpen` from `modules/artifacts/store.ts`
     - `processesSectionOpen` and `setProcessesSectionOpen` from `modules/processes/store.ts`
   - Keep `showHiddenFiles` and `finishedListOpen` as they are. They are display preferences, not panels.
4. **Selected-agent hook**: create one hook, for example `useAgentSection(id)` in `sessions/hooks/`. It returns `{ open, setOpen }` for `selectedAgent`. If no agent is selected, it returns the default and a no-op setter.
   - Rewrite `sessions/hooks/use-chat-sections.ts` on top of it.
   - Replace the direct store reads in `sessions/components/classic-chat-layout.tsx` (around lines 145–150, Files, Artifacts and the phone's Processes section).
5. **Callers that open a section**: each one opens the section of the agent it acts on.
   - `modules/files/hooks/use-file-tree.ts` → `revealFiles` uses `selectedAgent` (already its argument).
   - `modules/getting-started/hooks/use-start-task.ts` → the `create-artifact` branch uses the agent whose chat is open (`selectedAgent`).
   - Search for any remaining `SectionOpen` reference with `rg -n "SectionOpen" packages/ui/src` and fix it the same way.
6. **Prune**: in `modules/agents/api/mutations.ts`, `useDeleteAgent` → `onSuccess` calls `forgetAgentPanels(variables.id)` beside `clearAgentDrafts`. Add the same call to `useLeaveAgent`'s `onSuccess`, and add an `onSuccess` if it has none.
7. **Tests**: update the existing tests that set or read the removed flags or keys so that they use the map. For example:
   - `chat-sections-closed-by-default.test.ts` seeds `platform-artifacts-open` and expects the section closed. After this change, it seeds the legacy key and expects it to be ignored and deleted.
   - `docked-file-panel-loading.test.ts`, `app-side-panel-buttons.test.ts` and `processes-reach.test.ts` reference these names.

   Keep each test's intent. Do not add new test files.

8. **Doc**: `docs/architecture/chat-view.md` → **Room for the conversation**.
   - Replace "the browser keeps each choice as a preference of the person, not of the Agent" with a description of the new behavior. Example: the browser keeps each choice per Agent, for this person, so every Agent's chat opens its sections as the person left them there, and an Agent they never opened one for starts closed.
   - Bump `Last verified:`.

## Acceptance criteria

- [ ] Opening Files or Artifacts in agent A's chat does not open it in agent B's chat. Switching back to A shows it open.
- [ ] After a reload, each agent's Files and Artifacts sections are as the person left them.
- [ ] An agent with no entry has Files and Artifacts closed, and the phone's Processes section open.
- [ ] Opening a file from the conversation, and the getting-started _Create an artifact_ task, open the section for the current agent only.
- [ ] The three legacy keys are removed when the app loads, and a stored value in them has no effect.
- [ ] When the person deletes or leaves an agent, the map entry for that agent is removed.
- [ ] `rg -n "filesSectionOpen|artifactsSectionOpen|processesSectionOpen" packages/ui/src` finds nothing.
- [ ] `mise run //packages/ui:test` and `mise run check` pass, including `check:format` and `check:lint`.
- [ ] The text in `chat-view.md` describes per-agent memory.

## Smoke test

Run `mise run //packages/ui:test` and `mise run check`. Then, on the cluster with this branch installed (clear the UI service worker first):

1. On agent A, open _File tree_ from the agent menu.
2. Switch to agent B. Files is closed.
3. Open _Artifacts_ on B. Switch to A. Only Files is open.
4. Reload. A still shows only Files, and B still shows only Artifacts.
5. In devtools, `localStorage["platform-agent-panels"]` has entries for A and B, and `platform-files-open` is gone.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
