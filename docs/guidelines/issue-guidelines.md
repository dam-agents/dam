# GitHub Issue Guidelines

Shared content guidelines for writing GitHub issues.

A GitHub issue should read like a product ticket, not an engineering plan.
The reader should understand **what problem exists** and **what success looks like** — enough context to see *why it matters*, without being told *how to build it*.

Keep it concise and easy to digest.

## Which type?

Decide the type first — it picks the template and acts as a signal for what kind of work this is.
Every issue is one of:

- **Epic** — coordinate a chunk of value across multiple issues.
  Owned by the Product Owner.
- **Feature** — build something a user can see.
- **Task** — do necessary work a user won't see: chores, tooling, upgrades, refactors.
- **Bug** — fix something that should work but doesn't.
- **Research Task** — learn something we don't yet know, before committing to build.

Features, tasks, bugs, and research tasks can attach to an epic.
If the issue clearly serves an existing epic, suggest it; if nothing fits, leave it out.
Epics have no parent.

## Style

- Prefer plain language over precise language.
  "Schedules" not "AgentSchedule ConfigMaps."
- Short paragraphs.
  Bulleted lists when enumerating distinct things.
- Bold the key noun in a bullet when it introduces a concept (e.g. "**heartbeat** — a recurring self-scheduled check").
- It's fine to flag open questions or naming uncertainty — invite the reader to push back.
- Concise but complete.
  If a subsection has nothing to say, cut it.
- **Be brief.** One idea per sentence.
  Active voice.
  Cut filler, restatement, and any sentence that carries no new fact.
  A reader should get the problem from the first paragraph.
  Length is not thoroughness.
- **No personal data.** This repo is public.
  Never name a person — no real names, Slack display names, GitHub logins, or emails — in the body, in Context, or in a quoted report.
  Attribute to a role instead: "a user", "a researcher", "the team".
  Do not link a message that identifies a person, even when that message is what motivated the issue — describe what the report showed instead.
  Two deliberate exceptions: the **Filed by** footer — see [Attribution](#attribution) — and the Slack link in **Follow up**, with the team member's handle when it's a DM — see [Follow up](#follow-up).
- **One bullet, one line.** Do not hard-wrap bullet or paragraph text, and do not indent continuation lines.
  Let the client wrap.
  Hard-wrapped bullets render as ragged, oddly indented text.
- **"As a user" always.** A user story's role is always "a user" — never a narrower persona like "an operator", "a designer", or "a PM", even when the ask came from one person's workflow.
  A narrow role makes the issue read as if it only serves that group, and it narrows how the team scopes the work.
- **State the problem, not the solution**, in the body.
  The **Problem** section says what is wrong today, and that is the only place it goes: the title says what is wanted — see [Titles](#titles).
  A prescribed fix constrains whoever picks the issue up; they should judge the approach themselves.
  **Goal** states the user-visible outcome, not the mechanism.
  Put a solution you have in mind under **Proposed solution**, with the reasoning, and leave the genuine alternatives in **Open Questions**.

## Titles

The title is the one line everyone reads: in a list, on the board, in a notification.
Keep it short, and make it say what is wanted.

- **Name what will be different when the issue is closed**, in about ten words.
  Start with a verb, or with the thing that changes: "Narrow a GitHub connection per agent", "A link to a deleted App says the App is gone".
- **Do not describe today's state.** A sentence about what is wrong reads the same as a sentence about what is wanted, so nobody scanning a list can tell which one it is.
  What is wrong today goes in the **Problem** section.
- **One clause.** A title that needs "and", "so" or a comma is doing the body's job.
  Cut the reason and the consequence; the body has them.
- **The outcome, not the implementation.** "Dismiss a network approval request without answering it" leaves the approach open; "Add a dismiss button to approval toasts" picks one.
- **By type:** a feature or an epic names the outcome, a **task** names the work ("Upgrade the node runtime"), a **bug** names the misbehaviour ("Run Now refuses on the first press after an image update"), and a **research task** asks the question.

| Instead of                                                                                        | Write                                                        |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| An agent created by another agent shows up as one of three special kinds, not as an agent         | Show a sub-agent as an ordinary agent under its creator      |
| Two agents that need different GitHub repositories need two connections                           | Narrow a GitHub connection per agent                         |
| The agent settings page does not show which settings change one agent and which change all agents | Show which agent settings are global and which are per agent |

## Acceptance criteria

A feature carries an Example Map — Rules, concrete Examples and open Questions — and a bug the Example that reproduces it, in a `## Done when` section, in the format of [acceptance-criteria.md](acceptance-criteria.md).
The map comes out of grilling with the person who asked, so an issue filed before its grilling has none yet, and the templates below do not ask for one.
A task and a research task keep a plain **Done when** that names the end state.

## Attribution

GitHub credits the account that files the issue.
**When that account is not the person who asked for the work, end the body with a Filed by footer** naming the person who did:

- An **agent** files under a credential it does not own, so compare that credential's owner to the requester.
  Filing another person's ask needs the footer; filing the credential owner's own ask does not.
- A **person filing on someone else's behalf** needs the footer too, for the same reason.
- A person filing their own ask does **not** need it.
  GitHub already credits the right person, and a footer would just repeat the author.

The format:

```markdown
---

_Filed by @<github-handle>_
```

Use the requester's GitHub handle so the footer @-mentions them and they follow the thread.
If the handle cannot be resolved, fall back in order: their full name, then their Slack handle.
Write a fallback without the `@` sigil — GitHub resolves a bare first name to an unrelated real account, so `@` on anything but a handle credits a stranger:

```markdown
---

_Filed by <full name or Slack handle>_
```

A best-effort footer beats a missing one; when the footer is required, never drop it because the handle is unknown, and never substitute the account that files.

This is the one place a real person is named — see **No personal data** above.
The footer credits a *team member* who asked for the work.
It never names a user, a reporter, or a research participant.

## Follow up

**When an issue comes from user feedback in Slack, end the body with a Follow up section linking the Slack thread where it was raised**, so whoever picks it up can go back to the user and tell them when it's fixed:

```markdown
## Follow up

- User request: <Slack thread permalink>
```

Link the thread where the user raised it, not the channel.
One bullet per thread when several users asked for the same thing.
The link is allowed even though the thread names the person: the IBM Slack workspace needs an IBM login, so it reveals nothing to a public reader.
Everything in **No personal data** still applies to the rest of the body.
Omit the section when the issue didn't come from Slack.

When the user raised it in a direct message, link the message and add the GitHub handle of the team member in that DM, in parentheses and without `@`.
Only the people in a DM can open its link, so this tells the team who can:

```markdown
- User request: <Slack DM permalink> (DM with <github-handle>)
```

## Templates

Every template starts with a **Title** — about ten words, no jargon, saying what is wanted (see [Titles](#titles)).
Prefix the title with `UI - ` when the change is in the web UI (e.g. `UI - Make a long artifact readable in the chat view's narrow column`) — that prefix is how the board groups UI work.
Every template then leads with **Context** — why we're here, what led to this.
Features, tasks, bugs, and research tasks may carry an **Epic** line; it's metadata for the draft, not part of the issue body — the epic link is applied when the issue is filed.
Every template ends with **Follow up** when the issue came from user feedback in Slack (see [Follow up](#follow-up)), then the **Filed by** footer, unless the account you file as belongs to the person who asked — see [Attribution](#attribution).

### Epic

An epic defines the value, not a single fix, and gives enough shape that issues can be attached to it with confidence.
It should make sense to anyone on the team.
The **Problem** is the most important part — spend the effort there.

```markdown
**Title:** Epic - <the value delivered, in a few words>

## Context

<Why we're investing here. What user or business problem led to this.>

## Problem

<The pain or opportunity this epic addresses. Who is affected and why it matters. This is the most important part.>

## Goal

<The outcome we want. Who benefits and how.>

## Scope

<What's included and what's not.>

## Open Questions

<Key decisions or unknowns.>

## Follow up

<only when the issue came from user feedback in Slack — otherwise omit this section>

- User request: <Slack thread permalink>

<omit this footer if the account you file as belongs to the person who asked>

---

_Filed by @<github-handle>_
```

### Feature

The **Problem** describes what's wrong or missing today from the user's point of view — a concrete scenario if it sharpens it, and why it matters.
The **Goal** is what success looks like as user-visible outcome.
The **User Stories** break the goal into the concrete things different users want to do and why.
Keep it problem-first: if you have a solution in mind, put it under **Proposed solution** and explain the reasoning — otherwise leave it open.
A feature is the type most likely to name an implementation in its title; write the title from the **Goal**, not from the mechanism.

```markdown
**Title:** <`UI - ` if the web UI; then about ten words — what the user can do or see when it is done, not how it is built>
**Epic:** <#NNN — epic title, if one clearly fits>

## Context

<Why we're doing this. What led here.>

## Problem

<What's wrong or missing today, from the user's perspective. A concrete scenario if it helps. Why it matters.>

## Goal

<What success looks like — the user-visible outcome, not the mechanism.>

## User Stories

<The value from the user's perspective, in the form "As a user, I want <capability> so that <benefit>." One per distinct need. The role is always "a user" — see **Style** above. For example: "As a user, I want to see a schedule's last run status so that I can tell at a glance whether it's healthy.">

- As a user, I want <capability> so that <benefit>.

## Scope

<optional — what's included and what's not>

## Proposed solution

<optional — the shape of a solution, if you have one. State it only if you show why, so others can reach the same conclusion; otherwise leave it open and let discussion get there.>

## Open Questions

<optional — decisions the team needs to make>

## Additional resources

<optional — links to designs, research, related issues, docs, or other supporting material>

## Follow up

<only when the issue came from user feedback in Slack — otherwise omit this section>

- User request: <Slack thread permalink>

<omit this footer if the account you file as belongs to the person who asked>

---

_Filed by @<github-handle>_
```

### Task

A task states the work and what it unblocks.
It's the one type where naming engineering work is expected — keep it as plain as the work allows.

```markdown
**Title:** <`UI - ` if the web UI; then about ten words — the work needed, not a chosen implementation>
**Epic:** <#NNN — epic title, if one clearly fits>

## Context

<Why this needs doing now.>

## Problem

<The work to be done, in plain language, and what it unblocks or improves.>

## Goal

<The outcome we want.>

## Done when

<The observable end state — how we know it's finished.>

## Follow up

<only when the issue came from user feedback in Slack — otherwise omit this section>

- User request: <Slack thread permalink>

<omit this footer if the account you file as belongs to the person who asked>

---

_Filed by @<github-handle>_
```

### Bug

Lead with observed vs. expected behavior.
Reproduction steps should be minimal and numbered.

```markdown
**Title:** <`UI - ` if the web UI; then about ten words — the misbehavior, not the suspected cause>
**Epic:** <#NNN — epic title, if one clearly fits>

## Context

<Environment, frequency, screenshots, logs, related issues.>

## Problem

<What's broken, and the user impact.>

## Expected Behavior

<What should happen.>

## Actual Behavior

<What happens instead.>

## Steps to Reproduce

1. <minimal, numbered steps>

## Follow up

<only when the issue came from user feedback in Slack — otherwise omit this section>

- User request: <Slack thread permalink>

<omit this footer if the account you file as belongs to the person who asked>

---

_Filed by @<github-handle>_
```

### Research Task

A research task defines what we need to learn and why, before committing to build.
The value is the knowledge it produces, so it's done when it produces an answer someone can act on — not when "research happened."

```markdown
**Title:** <`UI - ` if the web UI; then about ten words — the question, not the answer>
**Epic:** <#NNN — epic title, if one clearly fits>

## Context

<Why we're researching this. What decision or problem led here.>

## Research Goal

<What we want to learn, in one or two sentences.>

## Research Questions

- <the specific questions this research must answer>

## Users / Audience

<Who or what we're learning about.>

## Sources of Insight

- <how we'll gather evidence: interviews, analytics, competitive research, support data, existing research>

## Decision it informs

<What choice or work this research unblocks — why we need the answer now, and what we'll do differently depending on what we find.>

## Done when

<The observable end state — the answer, recommendation, or artifact produced, and where it lands.>

## Additional resources

<optional — links to existing research, related issues, docs, or other supporting material>

## Follow up

<only when the issue came from user feedback in Slack — otherwise omit this section>

- User request: <Slack thread permalink>

<omit this footer if the account you file as belongs to the person who asked>

---

_Filed by @<github-handle>_
```
