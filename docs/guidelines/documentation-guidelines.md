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

Architecture pages describe the current system: what each subsystem is, why it exists, how it works and what it promises.
The code, its tests and the ADRs hold the detail.
How to write a page — its shape, its length, its words and its pictures — is the [architecture style guide](architecture-style-guide.md).

- One page per subsystem under [`docs/architecture/`](../architecture/), linked from [`docs/architecture.md`](../architecture.md).
  A new subsystem gets a new page and a line on the landing page.
- One page owns each concept; other pages say it in a line and link there.
- A page stands alone: a reader never needs an ADR to understand it, and no page links to one.
- **Drift rule:** a change to what a subsystem does or owns updates its page in the same pull request.
