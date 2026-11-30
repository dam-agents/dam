# 02 — Browser, Git Changes and Processes docks per agent

**Depends on:** 01-sections-per-agent
**Part of:** Each agent's chat remembers its panels — see [README](./README.md)

## Context

The browser, Git Changes and Processes panels are the agent-level docks.
They close on every way into a chat, because `resetChatContext` sets `dock` to `null`.
This slice records the agent-level dock that the person leaves showing in the agent-panels map from 01.
It restores that dock each time the agent's chat is entered: when the person switches agents, opens a session from the sidebar, goes back or forward, or loads or reloads the page.
Item docks (`file`, `artifact`, `process-output`, `delegation`) are never remembered, because the item they show may be gone.

## Implementation plan

Apply `/react-ui-engineering` while implementing.

1. **Pure helpers** in `sessions/lib/agent-panels.ts`:
   - `rememberedDock(dock: Dock | null): AgentPanels["dock"] | null`. For `browser`, `changes` or `processes` it returns the kind. For any other dock, or `null`, it returns `undefined` (nothing to remember).
   - `restoredDock(map, agentId): Dock | null`. It builds `{ kind, agentId }` from the entry, or returns `null`.
2. **Record**: in `sessions/store/side-panel.ts` → `setDock`, after computing the new state:
   - If `selectedAgent` is set and the call is a person's change, write `rememberedDock(dock)` for that agent through the 01 slice (`withAgentPanels` + `writeAgentPanels`).
   - Only the agent-level docks have an `agentId`. Use `dock.agentId` when it is present, and use `selectedAgent` otherwise.
   - This also covers a `file` or `artifact` that replaces the browser: the record is cleared, because the person left an item showing and not the browser.
   - `resetChatContext` writes `dock: null` directly and does not go through `setDock`. Keep it that way, so that leaving a chat never clears the record.
3. **Restore**: add a store action `restoreAgentDock()`. It sets `dock` to `restoredDock(agentPanels, selectedAgent)` directly, without `setDock`, so it neither records nor asks to discard a draft. It also sets `sidePanelTab` the way `setDock` does (`dockTab[kind]`). It does nothing when `view` is not a chat view or when no agent is selected. Call it:
   - In `sessions/store/sessions.ts` → `leaveChatContext` → `leave`, after `navigate()`.
   - In `platform/hooks/use-browser-history.ts` → `applyRoute`, in the chat-route branch, after the `setState` that sets `selectedAgent`. This covers first load, reload, back and forward.
   - Check the other callers of `resetChatContext` (for example `sessions.ts:209`, which deletes the session that is open). Each one that stays in the same agent's chat also restores.
4. **Availability**: do not add a separate check. `visibleSidePanelTab` and the panels' own guards (`useBrowserAvailable`, `changesAvailable`, `processesEnabled`) already hide a dock the agent cannot show. Verify this in the browser for a restored `browser` on an agent without `requireConnectionAddress` and a restored `changes` on an agent with no repository. If a restored dock shows a broken panel, drop it in `restoreAgentDock` with the same availability that `chat-view.tsx` computes, and say why in a short comment.
5. **Tests**: update existing tests that expect `resetChatContext` or an agent switch to leave `dock` null when a record exists, if any break. Do not add new test files.
6. **Docs**:
   - `docs/architecture/chat-view.md` → **Room for the conversation**: one sentence. Example: the Agent's browser, Git Changes and Processes, docked beside the conversation, are kept per Agent the same way and come back when its chat is opened again; an open file, artifact, process output or delegation is not kept.
   - Check `browser-panel.md`, `agent-changes.md` and `agent-processes.md` for text that says these panels close when the person switches agents. Correct that text, and bump `Last verified:` on each page you edit.

## Acceptance criteria

- [ ] A browser, Git Changes or Processes panel left open on agent A comes back when the person returns to A from another agent, from Home or from the sidebar's session list.
- [ ] After a reload on A, the same panel is open.
- [ ] Opening a dock on B does not change what A restores.
- [ ] Closing the panel, or opening a file, artifact, process output or delegation in its place, clears the record for that agent. After a return, nothing is docked.
- [ ] A restore never shows the discard-draft prompt and never wakes an agent that is asleep, beyond what opening its chat already does.
- [ ] A restored dock that the agent cannot show stays hidden, as it does today.
- [ ] `mise run //packages/ui:test` and `mise run check` pass, including `check:format` and `check:lint`.
- [ ] The architecture pages describe the docks as remembered per agent.

## Smoke test

Run `mise run //packages/ui:test` and `mise run check`. Then, on the cluster with this branch installed (clear the UI service worker first):

1. On agent B (with a browser), open _Browser_ from the agent menu.
2. Switch to agent A. No browser is shown.
3. Go back to B. The browser is shown.
4. Reload on B. The browser is shown again.
5. On B, open a file from the tree in place of the browser. Switch to A and back. Nothing is docked.
6. On an agent with a repository, open _Git Changes_, go to Home and come back. Git Changes is shown.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
