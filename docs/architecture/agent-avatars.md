# Agent avatars

Last verified: 2026-11-30

## Overview

Every Agent shows one of eight fixed characters built from the Eye-Bee-M rebus, or a [custom avatar](#custom-avatars), beside its name wherever the UI shows the Agent, and its chat messages carry its name.
The characters tell a user's Agents apart at a glance and show each one's state without a label.

## Choosing a character

The owner picks the character in the Agent's settings, or with `dam agent update --avatar` ([CLI](cli.md#agent-lifecycle)), and the choice is stored on the Agent's definition, so renaming keeps it.
Going back to the default (`--avatar-default`) clears the stored choice.
A user picks only from the characters they unlocked on the [Getting Started Checklist](getting-started.md); the rest show as eggs.
A create from the UI stores the unlocked character the owner uses least, so new Agents differ by default; the kit modal shows it, or the kit's own avatar when the kit declares one, and lets the owner pick another before applying.
A kit's character is the one exception to the unlock rule: the kit author chose it, so the modal applies it even when the owner has not unlocked it.
An Agent with no stored choice, or one the platform does not know, shows a character picked by a hash of its name and its owner's identity.
A rename of an Agent with no stored choice stores the character it showed before the rename, so the avatar does not change; the api-server does this for every client.

## Custom avatars

Behind the `custom-avatars` [experimental feature](features.md), the picker and the CLI also take one emoji, or an uploaded JPG or PNG.
The definition then stores `emoji:<emoji>` or `image:<id>`; anything else that is not a known character falls back to the hashed character.
An emoji is accepted only as a single RGI emoji, and is drawn as SVG text, so it looks like the viewer's system emoji.
An upload is at most 2 MB; the api-server crops it to a 512 px square PNG and stores it in Postgres under the SHA-256 of that PNG.
It is served without sign-in, because an `<img>` sends no token; the id is a hash, so it cannot be guessed, and the image never changes.
An hourly sweep deletes uploaded images older than a day that no Agent, no resolved Starter Kit and no login page testimonial names, with their Slack icon URLs; the day covers an upload not yet saved onto a definition.
A [Starter Kit](starter-kits.md) can declare the avatar its Agents start with, a custom one included.
A custom avatar has no eyes, so it shows sleep with a *zzz* mark instead ([state](#state)).

## State

The eyes follow the [lifecycle](agent-lifecycle.md): open while the Agent runs, working or idle, and closed while it sleeps.
A sleeping avatar keeps its colours; an emoji or an upload, which has no eyes to close, carries a grey *zzz* at its top right.
An avatar of a deleted Agent looks the same as a sleeping one, but grey.
A sleeping character twitches now and then.
Each awake character makes its own small gesture on hover, a sleeping one breathes, and the waking screen loops the gesture while an Agent starts ([lifecycle](agent-lifecycle.md#wake)).
Motion stops when the user's system asks for reduced motion.

## One drawing everywhere

The drawing is shared by the UI and the api-server, so every surface shows the same character.
Slack replies are the one place an avatar leaves the browser: where a workspace grants the persona scope, the api-server renders the character to a PNG, or reads the uploaded one, and uploads it to a public image host for the message icon ([channels](channels.md#slack-scopes-required-vs-optional)).
An emoji avatar is never uploaded: Slack gets the public Twemoji PNG for it, so it looks different from the UI's system emoji.
The share page of an artifact an Agent published shows the Agent's avatar as its tab icon, unless the artifact has an icon of its own ([artifact library](artifact-library.md#the-share-host--trust-boundary)).
