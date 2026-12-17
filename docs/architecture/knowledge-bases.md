# Knowledge Bases

Last verified: 2026-12-17

A **Knowledge Base** is an Agent that builds and maintains a body of knowledge the user works with through chat.
The platform owns almost none of it: no ingestion pipeline, no query API, no knowledge schema.
The behavior lives in the agent.
The platform provides the shell: a starter kit that creates it.

## How it works

### What makes an agent a Knowledge Base

A Knowledge Base is a plain Agent in every other way: lifecycle, sessions, connections, schedules and budgets.
It lists on Home beside every other agent, badged by the kit that made it, and opens, configures and deletes like any other.
Deleting the agent deletes the Knowledge Base.

Its starter kit marks itself a knowledge-base kit and declares an **Install Command**: a one-shot shell command that bootstraps the agent's knowledge tooling in its workspace.
No agent turn is involved.
The kit page shows a knowledge-base kit's seed as the repository the base starts from.

An agent made before kits carries the `knowledge-base` Agent Kind instead.

### Creating one

The knowledge base templates are ordinary starter kits in the curated catalog, each living in the toolkit repository it installs ([starter kits](starter-kits.md)).
Creating one is the kit apply, from the same kit modal every kit uses:

1. **Create the agent**, with the toolkit repository as its workspace seed, at the commit the catalog resolved.
   Each session picks its harness and provider, as on any agent.
2. **Run the Install Command** as a one-shot runtime event, on the same durable rail as other runtime events ([runtime delivery](runtime-delivery.md)).
   It waits until the machine is up, then runs in the workspace with the machine's own egress.
   It runs what the seed already brought in, so the install needs no network, and it runs once even when redelivered.
3. **Open the first session**, queued behind the install, on the briefing the platform composes from the kit and the agent's state.
   The briefing ends at the `ONBOARDING.md` the seed brought in, so the fresh agent introduces itself before the user does anything.

The bootstrap lands its tooling where the running harness reads it.
The harness images name their **harness family** to the installer, and the installer detects the harness itself on a custom image.
The greeting cannot race the install, since the rail runs an agent's events in order.
An install that keeps failing is marked failed, the agent shows the failure with a retry, and the first session then reports what is missing.

## Guarantees

- The platform owns no ingestion, query API or knowledge schema; the agent does.
- Nothing outside the agent reads its knowledge: no share, snapshot or by-link endpoint exists.
- The Install Command runs once per agent, even when its event is redelivered.

## Related

- [starter-kits](starter-kits.md): the kit apply that creates a knowledge base.
- [runtime-delivery](runtime-delivery.md): the rail that runs the Install Command and the first session.
