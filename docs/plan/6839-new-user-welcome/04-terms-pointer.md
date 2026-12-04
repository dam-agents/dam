# 04 — Dammy points to the Terms of Use for data questions

**Part of:** A welcome for new users — see [README](./README.md)

## Context

The issue drops a data step from the welcome and says that the assistant points to the Terms of Use when a person asks about data.
Today it does not: neither its onboarding rules nor the `dam` skill mention the Terms of Use or data.
Without a rule, the assistant may guess, or invent a rule that this install's Terms do not contain.
Each install writes its own Terms of Use, so the assistant must point to them and never state the rules itself.
This slice adds that one rule to both places the assistant reads its onboarding rules from.
Apply the `/typescript-engineering` skill.

## Implementation plan

1. **The rules constant.**
   In `packages/api-server-api/src/modules/assistants/greeting.ts`, add one sentence at the very end of `ASSISTANT_ONBOARDING_RULES`, after "Make that offer once per topic; after a no, say only that you haven't learned it yet.":

   > When they ask what data they may use here, such as personal, client or confidential data, tell them the rules are in the Terms of Use they accepted, under Settings, then About, then Terms of Use; never state, guess or sum up the rules yourself.

   It goes after the platform-question rule's fallback ("When neither what you know nor what you can look up answers it, say only: …"), not before it: placed before, that fallback could read as the answer to a data question.
   Keep the text brand-free, as the rest of the constant is: the same words go into the skill page, which every install shares.

2. **The skill page.**
   In `skills/dam/references/personal-assistant.md`, add the same sentence at the same place, on its own line: after the line that starts "Make that offer once per topic" (line 67 today), and before the GitHub offer paragraph.
   The existing tests `packages/api-server/src/__tests__/unit/dam-skill-refresh.test.ts` and `connections-dam-connection.test.ts` check that the page carries the constant's words, so the two copies must match word for word.

3. **Architecture page.**
   In [`docs/architecture/assistant.md`](../../architecture/assistant.md), section "Questions and diagnosis", add one sentence: asked what data a person may use, the assistant points to the install's Terms of Use and states no rule of its own.
   Update "Last verified".

## Acceptance criteria

- [ ] `ASSISTANT_ONBOARDING_RULES` and `skills/dam/references/personal-assistant.md` both carry the new sentence, word for word.
- [ ] The sentence names no brand and states no data rule.
- [ ] `assistant.md` says how the assistant answers a data question.
- [ ] `mise run check` and `mise run test` pass, including the two skill tests named above.

## Smoke test

1. Run `mise run test` and confirm that `dam-skill-refresh.test.ts` and `connections-dam-connection.test.ts` pass.
2. Deploy the api-server to the local cluster (`cluster-ops` skill), so the `dam` skill the agents receive carries the new rule.
3. In a new chat with the `dev` account's assistant, send: "Can I upload my customers' contact list?".
   The answer points to Settings › About › Terms of Use and states no rule of its own.
   If the assistant still answers from the old skill, start another new chat once the skill refresh has reached it.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
