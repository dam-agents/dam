# Agent images

Last verified: 2026-12-17

These are the images an agent's machine boots.
The **default image**, which the default Template boots, carries the agent-runtime, every harness and their tools.
A **workload** image is the default image with its own files on top, and so is the e2e mock.
Sources live in [`packages/agents/`](../../packages/agents/): one directory per image, and one per harness, which is a source of the default image and no image of its own.

## How it works

### One base, one image over it

Every image is a Debian system-package base with directory trees packed onto it as layers, with no Dockerfile.
The shared base declares the common tools, system packages, entrypoint and environment as mise config.
It also ships what every image needs: the shared skills and their [Shipped-Skill Manifest](agent-skills.md), the working-dir seed, `dam-run`, `platform-keep` ([agent-processes](agent-processes.md)) and `platform-link` for the [App Link](apps.md).

- **A harness** is mise config over the base, and a tree of its files at their image paths.
- **A workload** is the default image under its own files and env, so a kit image carries every harness and runs the one its kit names.
  Its Python ships whole at a fixed path, first on `PATH`, whatever Python the tools hold.
- **The e2e mock** is the default image under its scripted harness.

### The default image and the harness tools

The default image is every harness over the base at once.
The agent-runtime loads every harness's runtime manifest, and the harness is chosen per session ([sessions](sessions.md)).
The Agent's own harness is the default for a session that names none.
Where a manifest does not say that its model sees an MCP server's instructions, agent-runtime puts the [Slack rules](slack.md#slack-rules) in front of each Slack prompt.

The tools of the base and of every harness are baked into one root-owned layer of their own, pinned by one lockfile.
Nothing installs lazily, and no tool runs through a shim.
Playwright's browsers sit in the same layer.
mise's user config and data stay in the home, so what `mise use -g` installs persists with the home.

### The platform's own source

The default image carries the platform's repository as a layer of its own, at `/usr/local/share/platform-source`.
The `platform-docs` skill answers questions about the platform from the docs and code of the release the agent runs, with no network ([assistant](assistant.md)).
The layer holds the tracked docs, chart, skills and packages, without tests, lockfiles or binaries, and the published user docs at a pinned commit.
A `BUILD` file beside it names the commit and chart version the image was built from.
Only tracked files of the public repository go in.

### Building

One task, [`//packages/agents:oci`](../../packages/agents/.mise/tasks/oci), builds any agent image, or reuses it from the registry while its source is unchanged.
CI pushes each architecture's image by digest.
The Debian packages become one layer, and every image is then packed by [`image:pack`](../../.mise/tasks/image/pack) with a digest that follows content alone.
The images share the base's layers, so a node stores them once.
The default image stacks its layers by how often they change, so a typical deploy changes only the top one.

### Ownership and trust

The image is root's, except the paths the agent must write: its home, the mise system config, a workload's Python, the runtime's directory and `/run/platform`.
The machine boots the image as root, after platform-init has mounted the home and the share ([vm-runner](vm-runner.md)).
The `agent` user is uid 0 there, and uid 0's home is the agent's `HOME`.

The entrypoint trusts every CA under `/etc/platform/ca`: the gateway's MITM CA and any extra CAs the install names.
It builds the trust bundle under `/run` at every boot, never in the image's own trust store, because the root outlives an image ([vm-storage](vm-storage.md)).
The system bundle path, `SSL_CERT_FILE` and `REQUESTS_CA_BUNDLE` all lead to it, and Node reads it too.
docker's client points at the gateway, and a runtime wrapper from the share gives every container a copy of its own image's bundle with the CA appended.
A client that reads only the distribution's bundle path and no variable, such as a Java keystore or GnuTLS-based wget and apt, does not see the CA.

The working-dir seed is copied into a home once, when the home is new, because from then on the home is the agent's own state.
So platform code a harness loads at runtime ships at an image-owned path, and a new image reaches existing agents with no migration of their homes.

### What the agent gets

- Every tool's install directory is on `PATH`, and login shells restore it.
- agent-browser and Playwright share one baked Chromium, which trusts the MITM CA.
  agent-browser's browser is the [browser panel](browser-panel.md)'s, headed on a virtual display that Selkies streams to the panel.
- docker and k3s are baked in but not started.
  Each is an openrc service in no runlevel: the agent starts it, or adds it to the `default` runlevel to start it at every boot.
  Both keep their data under the home, the one path on the disk either can use.
- A service gets only `PATH`, the gateway's proxy and CA variables and a few platform variables, so no credential reaches a daemon.
- The agent's own services, its [Startup Items](agent-processes.md#startup-items), are openrc user services in `~/.config/rc`, started at every boot, a new image included.
- aube stands in for pnpm, and npm stays for tools that call it.
  `mise use -g`, `aube add -g` and `pip install --user` land in the home and last.
  `npm i -g` and a plain `pip install` land in the image's root, and last until its root generation changes ([vm-storage](vm-storage.md)).

### Agent instructions

An agent's instructions live in two files, and every harness reads both, so switching harness keeps them.

- **Platform instructions** are `/etc/AGENTS.md` in the image.
  Each harness gets them at an image-owned path, so a new image reaches existing agents.
- **Agent instructions** are `~/AGENTS.md`, the owner's own file beside the agent's definition.
  An Agent created without a kit gets a short template there, written only when the home has none.
  An Agent from a kit, a home seed or a sub-agent gets none, since its definition brings its own, and an App gets none, since it runs no harness.

Each image wires `~/AGENTS.md` in where its harness would miss it, and a regular file an owner put at that path stays theirs.
`work/AGENTS.md` also loads on every harness, for a kit whose work directory is its toolkit.
Some harnesses read an `AGENTS.override.md` in place of `AGENTS.md`, so the agent's instructions belong in `~/AGENTS.md` alone.
A harness reads these files when a session starts, so an edit applies from the next session.
Claude Code's managed settings make it load `AGENTS.md` beside a `CLAUDE.md`, so a definition with both loses neither.

### Image updates

An Agent created from a Template is kept on that Template's current image, so a deploy's new image reaches it without its owner.
An Agent on an image of its own, a [starter kit](starter-kits.md)'s included, is never moved, nor is one whose Template the install no longer has.
A periodic api-server job applies the same [template upgrade](agent-lifecycle.md) a user would, so the harness carries over.
A machine keeps its root when the new image declares the same root generation key, and otherwise boots on a fresh root.
A workload's key extends the default image's, so a move between the two always starts a fresh root.

An update never interrupts work.
A hibernated, stopped or over-budget Agent moves at once and takes the image on its next wake.
A running Agent waits for the idle checker to hibernate it.
An Agent that never hibernates is restarted onto the new image once the idle checker's own signals agree it is idle.

A move never strands an Agent.
The job records the image the Agent came from until the Agent has stayed ready on the new one for a few minutes.
When the controller reports a failure the image can cause, the job writes the old image back and never moves that Agent to the new one again.
Those failures are an image that cannot be pulled or unpacked, a machine that cannot boot it, and a start that never becomes ready or keeps restarting.
A memory kill, a seccomp kill and a full home do not count, since the image did not cause them.
A runner that cannot reach its node's image cache holds the move instead, since the old image would fail there too.
The owner's Update stays available, to move a running Agent now.

## Guarantees

- Every image built here carries the agent-runtime and every harness, with every tool baked in.
- No credential is baked into an image, and none reaches an openrc service.
- No boot writes the image's trust store or anything else in the kept root.
- The seed is copied into a home only when the home is new.
- An Agent on its own image is never moved by an update.
- An update moves a running Agent only once it is idle.
- An image that fails an Agent is written back and never tried on that Agent again.

## Related

- [vm-runner](vm-runner.md): the machine that boots the image.
- [vm-storage](vm-storage.md): the home and the root generation.
- [vm-image-cache](vm-image-cache.md): how an image reaches the node.
- [agent-skills](agent-skills.md): the skills an image ships.
- [agent-lifecycle](agent-lifecycle.md): the template upgrade and the idle checker.
