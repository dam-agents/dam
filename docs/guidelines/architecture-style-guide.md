# Architecture style guide

How to write a page under [`docs/architecture/`](../architecture/) and the landing page [`docs/architecture.md`](../architecture.md).
`mise run check` enforces the rules marked **(checked)** on every page a pull request changes.

## Who reads a page

Write for a person new to DAM: an engineer on their first week, or a security reviewer.
After one read they know what the subsystem is, why it exists, how it works and what it promises.
Someone who must change the code reads the page first and then the code.
The code, its tests and the ADRs hold the detail; the page holds the concept.

## The shape of a page

```markdown
# Title

Last verified: YYYY-MM-DD

Two to four sentences: what it is, what it is for, and who uses it.

<picture>…</picture>

## How it works

## Guarantees

## Related
```

- **Opening (checked).** At most 80 words, before the first heading.
  A reader who stops here knows what the subsystem is.
- **A picture** where it helps: the subsystem's parts, or one flow as a sequence.
  See [Pictures](#pictures).
- **How it works.** The main path, in plain prose or numbered steps.
  Leave out the rare paths unless they change the concept.
- **Guarantees.** The rules that always hold, one line each, for example "A machine never holds a credential".
  This is where a rule goes that nothing else shows.
- **Related.** Links to the pages this one touches, one line each, with what to find there.
- Other sections are welcome when they explain a concept, such as **Limits** or **Security**.
  Keep the order: what, how, guarantees, related.
- `Last verified: YYYY-MM-DD` sits under the title **(checked)**.
  Bump it whenever you edit the page.

## Length

- **At most 1,500 words per page (checked)**, about a six-minute read.
  Over the limit means the page dropped to the level of the code, or covers two subsystems: cut the detail, or split the page.
- **At most 30 words per sentence (checked).** Aim for 15 to 20.
- One sentence per line, as everywhere in the docs ([formatting](documentation-guidelines.md#formatting)).
- One idea per paragraph, three to five sentences.

## What a page leaves out

The code says it better, and a page that repeats it drifts:

- names of fields, functions, types, files, packages, environment variables and tables;
- numbers that tuning changes: timeouts, retry counts, sizes, intervals;
- error messages and log lines;
- history: "formerly", "before", "now also", and why an alternative lost (that is the ADR's job);
- edge cases that do not change what the reader understands;
- rollout flags and migration steps.

Keep a detail only when the concept is wrong without it, and say it in the concept's words.
A configuration key an operator sets may stay, in backticks.

## Words

- Plain English: short words, active voice, present tense.
- Use the term from the [ubiquitous language](../ubiquitous-language.md), the same term every time.
  Bold it once where the page introduces it.
- Name components by their code names: `api-server`, `controller`, `agent-runtime`, `gateway`.
- Prefer two sentences to one sentence with a dash, a semicolon or a parenthesis.
- Say what happens, not what does not: "The gateway adds the credential", not "The agent never adds it".
- No "note that", "i.e.", "basically" or "simply".

### Before and after

Before, one sentence of 75 words:

> A binding **is** its (Agent, workspace, conversation) triple — a conversation id names one conversation only inside the Slack workspace it belongs to, so the workspace is part of what a binding is — and nothing moves one: reaching an Agent from somewhere else is a connect there and a release here, each its own deliberate act.

After, three sentences:

> A **binding** connects one Agent to one conversation in one Slack workspace.
> A binding never moves.
> To reach the Agent from another conversation, connect it there and release it here.

## Pictures

A picture is a spec in [`docs/diagrams/`](../diagrams/), one JSON file each, drawn into a light and a dark SVG committed beside it.
There are two kinds: a **map** of boxes in zones, and a **sequence** of messages between participants.

- **Change a picture by changing its spec.** Run `mise run //docs:fix:diagrams`, then commit the spec and both SVGs.
  The check fails on an SVG that differs from its spec.
- **A map places, it does not lay out.** Each box and zone names its grid cell (`col`, `row`, or a `[from, to]` span), and sizes come from the text.
  Arrows are straight when their boxes share a row or column and bend once otherwise (`route`); `offset` moves one aside.
- **A sequence** lists its `participants` left to right and its `messages` top to bottom.
  A message is `from`, `to` and a `label`, with `dashed` for an answer and `sub` for a second line.
  A `note` sits `over` one participant or two, and a `frame` groups messages into labelled sections, one per branch or loop.
  `numbered: true` numbers the messages, so the prose can name a step.
- **The check refuses** an arrow through a box or a zone's name, labels that overlap, and a picture wider than the 960 px a page shows.
  Move a box, shorten a label, or split the picture.
- **Name the code.** Every box or participant of ours, and every arrow across a zone border, has a `code` reference: a path, or `path#text` for a text that file must contain.
  What is not ours is `external: true`.
  `mise run //docs:check:diagram-code` fails on a reference to code that is gone.
- **Zones are trust boundaries.** The colours say who holds what: `control`, `boundary`, `workspace`, `neutral`.
- **Embed both themes** with `<picture>`: a `<source media="(prefers-color-scheme: dark)">` for the dark SVG, and an `<img>` of the light one with a short `alt`.
  The check fails on an embed of a picture that is not there, a page that shows one theme only, and a diagram no page shows.
- **No Mermaid (checked).**
- `mise run //docs:fix:diagrams -- --worst-case <dir>` draws every picture at the widest text a reader's font may give.

## Links

- Link repo-relative, to main, with no commit pins.
- Never link to an ADR.
- Link to code only for what the page cannot say in words, such as the contract package of a protocol.
