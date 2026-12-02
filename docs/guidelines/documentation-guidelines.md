# Documentation Guidelines

Rules for writing project documentation under [`docs/`](../).

## Structure

Docs are split into a few kinds.
Pick the right one before writing — putting the wrong content in the wrong place is the most common drift source.

- **Guidelines** ([`docs/guidelines/`](.))
  — rules to follow when writing docs, issues, or PRs.
  This page is one.
  Prescriptive, not descriptive.

- **Strategy** ([`docs/strategy/`](../strategy/)), indexed from [`docs/strategy.md`](../strategy.md) — high-level overview of what Platform is trying to be, for product, security, and positioning audiences.
  Independent of how the current system happens to be built.

- **Architecture** ([`docs/architecture/`](../architecture/)) — the authoritative architectural overview of the system as it exists today.
  One page per subsystem, indexed from [`docs/architecture.md`](../architecture.md).

- **ADRs** ([`docs/adrs/`](../adrs/)) — Architecture Decision Records.
  Filed *before* work begins on anything that requires an important decision, so the reasoning is captured up front.
  One ADR per decision.
  Immutable after acceptance; superseded, not rewritten.
  Use the `/adr` skill.
  ADRs are **human-first**: agents create them, and read them only when authoring an ADR or recompiling docs; ordinary work uses the architecture pages.
  No code or documentation links or references an ADR.
  Architecture pages are the agent-facing source of truth.

## Formatting

In every Markdown file, prose has one sentence per line: a single newline after each sentence, and a blank line between paragraphs as usual.
Markdown renders both the same, and a diff or merge conflict then covers the sentence that changed, not the whole paragraph.
`mise run fix:markdown` formats the files with panache as GitHub-Flavored Markdown (`mise run fix` includes it), and `mise run check:markdown` fails on a file it would change; [`panache.toml`](../../panache.toml) configures it.
Besides the sentence breaks, the formatter also pads table columns to one width and normalizes emphasis, list markers and rules; let it, rather than hand-aligning.
Accepted ADRs and vendored upstream skills are exempt, because they are never edited here.
A generated Markdown file is excluded in `panache.toml`, because its generator's check compares bytes; the generator emits one sentence per line itself.

## Vocabulary

Use the ubiquitous language defined in [`docs/ubiquitous-language.md`](../ubiquitous-language.md).
Terms there (Template, Agent, Session, Channel, Secret, …) are scoped to bounded contexts — match that scoping in docs.
Docs do not introduce new domain terms; code does, and docs follow.

## Architecture Documentation Guidelines

Architecture pages are the **authoritative, self-contained description of the current system** — both what it looks like and enough of the *why* to work in it.
That "why" is **operational** — the couplings and invariants you need to work in the system — not **decision history** (why an alternative was weighed and rejected), which lives in the ADR log.
They must stand alone: a reader never needs an ADR to understand a page, and pages never link to ADRs.
Make drift the harder path, not the default.

### Structure

- One page per subsystem under [`docs/architecture/`](../architecture/), indexed from [`docs/architecture.md`](../architecture.md).
- Adding a new subsystem means adding a new page and linking it from the landing page.
- No shared template.
  Free-form per page, under a per-page cap on its letters and digits — whitespace, punctuation and Markdown syntax do not count (enforced by `mise run check` and a write-time hook).
  The cap is a forcing function, not a style rule: going over means the page dropped to the level of the code, or grew to cover more than one subsystem.
  Reconcile by raising the level and cutting volatile detail, or by splitting the subsystem and reconsidering its boundaries — not by rewording to fit.
  Do not offload description into an ADR to relieve size: the log holds decisions authored when they were made, not documentation spillover.
- Cross-page concept ownership: one page owns each concept in depth; others one-liner + cross-link.

### Mandatory headers

Each subsystem page starts with one header directly under the title:

- `Last verified: YYYY-MM-DD` — bumped whenever you edit the page.
  A date older than the last subsystem refactor is a smell.

### Content policy

**Durable content only.** Architecture pages outlive refactors; volatile facts rot.
Write at the level of architecture — roles, decisions, couplings, and contracts — in the project's [ubiquitous language](#vocabulary), not at the level of the code.
If a sentence would break when someone renames a field, reorders a function's arguments, or adds an optional property, it is pitched too low — raise it until it describes the *meaning*, not the *shape*.

- **Include**: component roles, who-talks-to-whom, protocols *and what their messages mean*, persistence substrates, resource-model invariants, framework-level tech, security layers, trust boundaries.
- **Omit**: exact package names, file paths, Helm template tree, implementation phase markers, library-level choices below framework level, and **code-level shape** — type signatures, field names, function arguments, enum members.
  Name the concept in domain vocabulary, not the symbol in the code.
- **Describe protocols semantically.** A protocol belongs on the page; its literal type signature does not.
  Say what is exchanged and what each outcome *means* — e.g. "`applyState` returns either *applied* (with any per-driver failures) or *stale*" — then link out to the contract package as the field-level source of truth.
  Do not transcribe the type; a reader who needs exact fields follows the link, and the page never drifts when those fields change.
- **Link out** for volatile content rather than restating it (repo paths like [`packages/`](../../packages/), [`helm/templates/`](../../helm/templates/)).

Shared vocabulary is what makes this safe: because [code names concepts in the same ubiquitous language the docs use](#vocabulary), speaking abstractly is not vaguer than the code — it is the same concept, named once, at the level that survives.

### Diagrams

A diagram is a spec in [`docs/diagrams/`](../diagrams/), one JSON file per picture, drawn into a light and a dark SVG committed beside it.

- **Change a picture by changing its spec**, then run `mise run //docs:fix:diagrams` and commit the spec and both SVGs; `mise run check` fails on SVGs that differ from their spec.
- **Place, do not lay out.** Each box and zone names its grid cell (`col`, `row`, or a `[from, to]` span); sizes come from the text.
  Arrows are straight when their boxes share a row or column, and bend once otherwise (`route`); `offset` moves one aside.
  The check refuses an arrow through a box or a zone's name, overlapping labels, and a picture wider than the 960 px a page shows — move a box, shorten a label or split the picture.
- **Name the code.** Every box of ours, and every arrow across a zone border, has a `code` reference: a path, or `path#text` for a text that file must contain.
  What is not ours is `external: true`; a note box needs none.
  `mise run //docs:check:diagram-code` fails on a reference to code that is gone, so a rename updates the picture in the same PR.
- **Zones are trust boundaries**, the colours say who holds what (`control`, `boundary`, `workspace`, `neutral`), and box titles use code names (`api-server`, `agent-runtime`, `gateway`, …).
- **Embed** both themes with `<picture>`: a `<source media="(prefers-color-scheme: dark)">` for the dark SVG and an `<img>` of the light one with a short `alt`.
  `mise run //docs:check:diagram-code` also fails on an embed of a picture that is not there, a page that shows one theme only, and a diagram no page shows.
  `mise run //docs:fix:diagrams -- --worst-case <dir>` draws every picture at the widest text a reader's font may give, to look at before a long label goes in.
- **Six pictures carry the landing page**, one per core concept, each also on the page that owns the concept; a subsystem page adds a picture only if it adds clarity.
- **Mermaid** remains only in diagrams not yet moved to a spec, sequence diagrams included; a new diagram is a spec.

### Links

- Repo-relative, pointing to main (no SHA pins).
- Never link to ADRs.

### Drift rule

When your work changes the behavior or responsibility of a subsystem, update its page in the same PR.
