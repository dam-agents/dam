---
id: 138
title: Architecture diagrams are drawn from specs that name their code
status: accepted
subsystem: documentation
tags: [docs, diagrams, mermaid, drift]
summary: Architecture diagrams are JSON specs under docs/diagrams that an in-repo, dependency-free renderer draws into committed light and dark SVGs; every box and every arrow across a trust boundary names the code it stands for, and the docs check fails on a stale picture, an overlap, a picture wider than a page, or a reference to code that is gone. Mermaid stays only for diagrams not yet moved.
---

# ADR-138: Architecture diagrams are drawn from specs that name their code

**Date:** 2026-12-02 **Status:** Accepted **Owner:** @jezekra1

## Context

A security review asked for an end-to-end picture of the platform: trust boundaries, every integration, and the identity each call carries.
The one system-context diagram on the landing page was a Mermaid flowchart of 17 arrows, laid out anew by Mermaid on every edit, with labels that collide and no legible way to nest one trust zone in another; reviewers judged it insufficient.
Nothing tied a box to code either: that diagram drew the agent's egress as its proxy setting, while what actually holds it is the machine's allowlist of one address.

## Decision

Architecture diagrams are JSON specs in `docs/diagrams/`, drawn by a renderer in this repository into a light and a dark SVG that are committed beside the spec and embedded with `<picture>`.
Every box of ours and every arrow that crosses a zone border names the code it stands for, as a path or a path and a text that path must contain.

- **The author places, the renderer measures.** A box sits in a grid cell the spec names; its size comes from its text, measured from a font's width table with headroom, so it fits a reader's font as well as the author's.
  Nothing is laid out automatically, so an edit moves only what it touches.
- **The docs check refuses a bad picture.** It fails when a committed SVG differs from a fresh render, when an arrow runs through a box or a zone's name, when two labels overlap, when a picture is wider than a doc page, or when a reference names a file or a text that is not there.
- **No dependency.** The renderer is plain Node, like the other docs tasks, and the SVG holds no script, style or font, which GitHub would strip.
- **Mermaid stays where a picture has not moved yet**, sequence diagrams included; a new diagram is a spec.

## Alternatives Considered

- **Mermaid** — automatic layout reflows on every edit, no nested zones, judged insufficient by the reviewers.
- **D2** — a binary for every checkout and CI job; its output looked generated in a trial; its best layout engine is licensed.
- **LikeC4** — exports no SVG; its Markdown export is Mermaid.
- **Structurizr or PlantUML C4** — a Java runtime, and the look the reviewers called dated.
- **Hand-drawn SVG (Figma, Excalidraw)** — no reviewable diff and no link to code, so it drifts silently.
- **An external diagram service** — a small project we would depend on for every doc build.

## Consequences

- **Easier:** a change to a box or an arrow is a one-line diff of the spec; moving or renaming code a picture names fails `check:diagram-code`, which resolves 68 references across six diagrams today.
- **Easier:** the pictures render on GitHub with no tool installed, and follow the reader's light or dark theme.
- **Harder:** the renderer is ours: about 800 lines and its tests, maintained with the docs.
- **Harder:** an author places every box, and arrows are straight or bend once, so a dense picture has to be split; four columns fit the 960 px page only with short labels.
- **Committed-to:** a reference proves that code exists, not that it does what the arrow says; a reviewer still reads the picture against the change.
- **Committed-to:** text is measured from Liberation Sans metrics; a reader's font much wider than that can still crowd a box, which the worst-case render shows.
