# Knowledge Bases

Last verified: 2026-12-11

A **Knowledge Base** is an Agent that builds and maintains a body of knowledge the user works with through chat, and that others can read.
The platform owns almost none of it: no ingestion pipeline, no query API, no knowledge schema.
The behavior lives in the agent.
The platform provides the shell: a starter kit that creates it, and a way to share a read-only snapshot of what it knows.

## How it works

### What makes an agent a Knowledge Base

A Knowledge Base is a plain Agent in every other way: lifecycle, sessions, connections, schedules and budgets.
It lists on Home beside every other agent, badged by the kit that made it, and opens, configures and deletes like any other.
Deleting the agent deletes the Knowledge Base.

Two things its starter kit declares make it one:

- **Share roots**: the workspace paths its share publishes.
  The kit apply stamps them on the Agent at create, so the sharing surfaces know what an agent publishes without asking which kit built it.
- **The Install Command**: a one-shot shell command that bootstraps the agent's knowledge tooling in its workspace.
  No agent turn is involved.

An agent made before kits carries the `knowledge-base` Agent Kind instead, and keeps the share roots its old template always had.

### Creating one

The knowledge base templates are ordinary starter kits in the curated catalog, each living in the toolkit repository it installs ([starter kits](starter-kits.md)).
Creating one is the kit apply, from the same kit modal every kit uses:

1. **Create the agent**, with its share roots stamped and the toolkit repository as its workspace seed, at the commit the catalog resolved.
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

### Sharing a snapshot

A knowledge base can be **shared** as a read-only MCP endpoint, so other people's agents query it without ingesting its sources again.
What is shared is a **published snapshot** of the share roots.
The UI shows no sharing surfaces, and creating new shares is paused and refused by the API.
Existing active shares remain served, refreshable, rotatable, and revocable.

The knowledge base's own agent computes each publish: it walks the share roots, hashes every text document, builds a full-text index and uploads.
The api-server stays the authority.
It authorizes the publish, issues every storage key, carries unchanged content forward, verifies what landed, and swaps the snapshot in one step.
Serving never touches the agent, so a snapshot keeps answering while the agent sleeps or is parked over budget.

Freshness is the agent's job.
It watches the shared folders, and after an edit and a quiet period it starts a publish with the api-server.
The owner, or the agent with `dam kb refresh` on itself, can also ask for a refresh at once.
The agent reads its share's state with `dam kb status`.

### Reading a share

The owner's handle is one durable **share string**, which can be copied again at any time.
Rotating it locks out every current holder.

Submitting the string creates a hidden managed connection that holds the share's secret ([connections](connections.md)).
While an agent holds at least one such grant, one built-in `knowledge-bases` MCP entry appears in its machine.
That entry calls the api-server inside the cluster, never through the egress gateway.
On each request the api-server reads the shares granted to the agent and checks each secret against the live share.
The same serving app also answers on the public share host, by link.

The tools are content-agnostic retrieval: list, read, search and grep.
No model runs in the serving path, so a query costs the owner nothing.
A share describes itself through a usage guide, a file the knowledge base's agent writes at the top of its first share root.

## Guarantees

- The platform owns no ingestion, query API or knowledge schema; the agent does.
- A share is read-only: no consumer request reaches an agent, its disk or a write path.
- A snapshot keeps serving while the agent sleeps, and a failed publish leaves the last good one serving.
- Creating new shares is refused while sharing is paused; rotating an existing share string cuts off every holder, and revoking ends the share.
- Revealing and rotating a share string are browser-only; no agent-facing tool returns the string.
- A publish never includes a file that resolves outside the share roots.
- The Install Command runs once per agent, even when its event is redelivered.

## Related

- [starter-kits](starter-kits.md): the kit apply that creates a knowledge base.
- [runtime-delivery](runtime-delivery.md): the rail that runs the Install Command and the first session.
- [connections](connections.md): the managed connection a share string creates.
- [agent-lifecycle](agent-lifecycle.md): how a publish keeps the agent awake.
