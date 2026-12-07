# Getting started

Last verified: 2026-12-07

The **Getting Started Checklist** introduces a new user to DAM one feature at a time.
It holds eight tasks, each a feature worth trying, and each task done unlocks one of the eight avatar characters an Agent can wear.
The checklist is per user, not per Agent, so a user with five Agents sees it once.

## How it works

The eight tasks are:

1. Create an Agent.
2. Send it a message.
3. Create a [connection](connections.md).
4. Add a [skill](skills.md).
5. Try a [starter kit](starter-kits.md).
6. Create a [schedule](schedules.md).
7. Create an [artifact](artifact-library.md).
8. Bind an Agent to a Slack [channel](channels.md).

### Done means it happened

A task is done when the api-server sees the domain event the feature already emits.
A click through the UI does not count by itself.
So a task counts the same from the browser, the CLI or a starter kit, or when an Agent does it with its own tools.
A Connection the platform makes for the person, the shared CurveBender or the DAM Connection, does not count as theirs.

A task unlocks a random character among the ones still locked.
The first Agent is the exception.
It unlocks the character it was created with while that character is still locked, so the avatar the user sees on it is the one they just unlocked.

The [assistant](assistant.md) is an Agent like any other here, and it counts as the person's first Agent.
Nobody made it by hand, so its unlock is recorded unseen, and the person's first chat with it plays the celebration.
The assistant can also report the schedule or the artifact that was the person's [first result](assistant.md#the-first-result), which finishes that task as done and seen.

### Who sees it

The api-server decides once, the first time it meets a user, whether the checklist applies.
A user who already owns an Agent at that moment used the product before the checklist existed.
They get every character at once, already seen, and no checklist.

### In the browser

The checklist is the **Get started** item in the sidebar footer: a progress ring, its label, and a count of the unlocks the user has not seen.
A click opens it in a popover with the ring, a strip of the eight characters, an egg for each one still locked, and the eight tasks.
Each task row opens the place where the task is done, and a chat task leaves a starting line in the composer.

Every unlock is pushed to the owner's open tabs as a live hint.
While the popover is open, it plays a short celebration for each unlock the user has not seen, one at a time, and then records it as seen.
Nothing else opens the popover: an unseen unlock puts a count on the item instead.
The item stays in the footer until every character is unlocked and seen.

### The welcome

The **welcome** is a short modal that tells a new person what the product is, that it costs them nothing, and that their [assistant](assistant.md) is the next step.
It opens over the assistant's chat on the first landing, and nothing else opens it, so a deep link never does.
The landing also takes a person there while their welcome is unseen, so someone who met the assistant in Slack first meets it too.
It has three steps, or two where the install has no shared CurveBender ([connection-presets](connection-presets.md#deployment-preset-curvebender)).
X, Esc and the last step's button close it; a click outside does not, and its links open new tabs.
The provider prompt, the avatar celebration and the greeting wait until it closes.
The assistant's record keeps the close, and people who used their assistant before the welcome existed never see it.

### Starting over

The one reset is the assistant's [onboarding reset](assistant.md#starting-it-over).
The button for it is on the hidden Internal features page ([features](features.md)).
It clears the checklist and the assistant's first result in one transaction, so a person who resets meets a first-timer's checklist.
Their welcome opens again at the next landing.
Characters already on Agents stay on them.

## Avatars

Every Agent shows one of eight fixed characters beside its name wherever the UI shows it.
The characters tell a user's Agents apart at a glance, and show each one's state without a label.
The eyes are open while the Agent runs and closed while it sleeps ([lifecycle](agent-lifecycle.md)).
A deleted Agent's avatar looks like a sleeping one, but grey.
Each character makes a small gesture on hover, and all motion stops when the user's system asks for reduced motion.

The owner picks the character in the Agent's settings, or with the [CLI](cli.md).
The choice is stored on the Agent's definition, so a rename keeps it.
The picker offers only the characters the user unlocked on the checklist, and shows the rest as eggs.
A create from the UI picks the unlocked character the owner uses least, so new Agents differ by default.
A kit that declares its own character is the one exception to the unlock rule: the kit author chose it, so it applies even when it is still locked.
An Agent with no stored choice shows a character picked from its name and its owner's identity.

The UI and the api-server share one drawing, so every surface shows the same character.
A Slack reply carries the character as its icon where the workspace grants the persona scope ([channels](channels.md)).
The share page of an artifact an Agent published shows the Agent's avatar as its tab icon, unless the artifact has an icon of its own.

## Guarantees

- A task counts by the event it emits, whatever surface or Agent did it.
- Concurrent unlocks for one user are serialized, so two tasks never unlock the same character.
- An unlock outlives the thing that earned it; only an onboarding reset locks a character again.
- A rename never changes an Agent's avatar: an Agent with no stored choice stores the one it showed before the rename.
- The lock is a UI affordance: the api-server accepts any character on an Agent.
- The welcome opens at most once per onboarding: only the first landing opens it, and only until the person closes it.

## Related

- [assistant](assistant.md): the first result and the onboarding reset.
- [features](features.md): the Internal features page that holds the reset button.
- [home-feed](home-feed.md): the sidebar the checklist sits in.
- [starter-kits](starter-kits.md): a kit's own avatar.
