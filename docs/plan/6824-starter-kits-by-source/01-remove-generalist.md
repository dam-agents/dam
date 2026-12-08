# 01 — Remove the Generalist from the kit list

**Part of:** Starter kits by source — see [README](./README.md)

## Context

The kit list shows "The Generalist", a card that creates a plain general agent.
It is not a starter kit, and Home and the sidebar **+** menu already create a general agent.
This slice removes the card from the page and the dialog, and moves the e2e step and the QA profile that use it to the sidebar menu.

## Implementation plan

Apply `/react-ui-engineering`.

1. In `packages/ui/src/modules/starter-kits/components/browse-kits-modal.tsx`, remove `DEFAULT_KIT`, the card with `data-testid="default-agent-card"`, and the `useCreateDefaultAgent` call that only the card uses.
   Remove any import that becomes unused.
   Update the component's description comment, which names "the Generalist card".
2. In `packages/ui/src/__tests__/unit/kit-link-import.test.ts`, delete the `useCreateDefaultAgent` mock if nothing in the rendered tree imports the hook any more.
3. In the e2e suite (`packages/e2e/acceptance/`), replace the Generalist step with one that creates a general agent from the sidebar **+** → **General agent**:
   - `features/agents/agents.feature` — rename the Rule "The Generalist makes a plain agent at once" and its Example and step, for example "Ada makes a general agent, known here as "first"".
   - `features/journeys/first-use.feature` — the same step (line 13) and the `@skip` comment that names the Generalist card (line 5).
   - `features/agents/starter-kits.feature` — the description line that says the Generalist is in `agents.feature`.
   - `src/steps/agents.steps.ts` — the step text and the driver call.
   - `src/drivers/driver.ts` — rename `makeFromGeneralist` (for example `makeGeneralAgent`).
   - `src/drivers/ui/agents.ts` — open Home, click the **+** of the sidebar's Agents section, then the menu item `sidebar-create-blank-agent`.
     Keep the rest: wait for `/chat/<id>` and read the agent's name and id.
   - `src/drivers/api/agents.ts` — rename the method; it still skips, with a reason that no longer names the Generalist.
4. In `.quality-inspector/qi-profile-dam/SKILL.md`, rewrite the line "Creating an agent in one click from the Generalist card …" (line 237) to say the sidebar **+** → **General agent**.

## Acceptance criteria

- [ ] Neither `/starter-kits` nor the "Browse starter kits" dialog shows a Generalist card.
- [ ] `grep -rn -i generalist packages/ui/src packages/e2e/acceptance .quality-inspector` finds nothing.
- [ ] The sidebar **+** → **General agent** still creates an agent and opens its chat.
- [ ] `mise run check` passes.

## Smoke test

Run `mise run //packages/ui:test`, `mise run //packages/e2e/acceptance:check:steps` and `mise run check`.
On the local cluster, run the renamed example with `mise run //packages/e2e/acceptance:run -- --grep "general agent"` (see the `cluster-ops` skill).
By hand: open `/starter-kits` and the dialog from Home, and confirm that no Generalist card shows; then create an agent from the sidebar **+** → **General agent**.
