# Agent Skills

Last verified: 2026-12-02

This page is the in-agent half of skills: which skill files sit on one agent, where each came from, and how they change.
The `agent-runtime` owns the files and nothing else.
It scans a source, installs a skill into the configured paths, lists what is on the disk, and publishes a skill upstream.
Catalogs, drift and ownership belong to the api-server side, on [skills](skills.md).

## How it works

Every call arrives from the api-server, and only the api-server can reach the `agent-runtime`'s port.
Every request to GitHub with a credential leaves through the agent's gateway, the only place a token exists.

### Local Skill

A **Local Skill** is a skill directory in some Skill Path, however it got there.
It may be installed from a source, written in place, uploaded, shipped in the image, or copied in by a kit's install command.
A Local Skill is known by the name in its manifest when it has one, and the runtime resolves that name to its directory.

### Skill Path

A **Skill Path** is a directory in the agent where the harness reads skills, set in the agent's runtime manifest.
Each harness image links its own skills directory onto that one store, so an install writes once whatever the harness.
An install writes the skill into every Skill Path, and an uninstall removes it from all of them.

### Skill Origin

Every Local Skill carries a **Skill Origin**, judged by the `agent-runtime` each time it lists the skills:

- **system**: the image ships a skill of that name, with the same content.
- **system-modified**: the image ships it, but the content differs.
- **user**: the image ships no skill of that name.

The reference is the image itself, in exactly two places: the pristine copy of the workspace, and the directory for skills staged for some agents only.
A skill the image puts anywhere else reads as the user's, so new features ship their skills in one of those two places.

The api-server refuses to publish any skill the image ships, edited or not, because an edit does not make it the user's.
A skill tracked as an Installed Skill Ref is exempt, because its source governs it.
A skill the image no longer ships has no pristine copy, so an edited copy of it reads as the user's.

### Image-Skill Lifecycle

The platform manages skills the image ships one skill at a time.
A local copy whose content matches a version the platform ever shipped is the platform's.
It is copied in once, updated when the image ships a newer version, and removed when the image stops shipping it.
Once the user changes it, it is the user's, and the platform never touches it again.

Three pieces carry that rule:

- The **Shipped-Skill Manifest**: the history of the content hash of every skill version any image ever shipped, baked into every image.
  A repository check makes sure every new skill version adds its hash.
- The **Seed Ledger**: a record on the agent's disk of which skills were already copied in, so a skill the user deletes never comes back.
- **Image-Skill Reconciliation**: the pass that updates or removes the platform's copies.
  It runs when the agent applies new state and once at boot, because an image upgrade alone delivers no state.
  It leaves any copy that does not match the manifest alone, and skips Installed Skill Refs.

### The service

- **Install** fetches the source at the requested version and copies the skill into every Skill Path.
  For GitHub it fetches the repository's archive, or only the source's directory when the api-server marks the skill for a [directory fetch](skills.md#fetch-mode).
  It never falls back to an archive the agent's egress denies.
  It asks GitHub anonymously first and with the token on a not-found, to tell a missing repository from a private one.
  Any other git host is cloned.
- **Scan** reads a source the same way at its head commit and lists its skills.
- **Read Skill File** reads one `SKILL.md` at a pinned commit, for a preview of a private source.
- **Publish** opens a branch and a pull request through GitHub's API, under an author the platform names; it never runs `git push`.
- **Write Local** turns uploaded Markdown into standalone Local Skills, one per file.
  It refuses the whole upload when any name clashes with an existing Local Skill.
- **Delete Local** removes a standalone skill's directory from every Skill Path.

Every read and write is capped in size per file and per skill.

When GitHub credentials arrive over the runtime channel, the `agent-runtime` points `git` at `gh`.
So a `git clone` of a private repository inside the machine goes through the gateway, instead of stopping at a password prompt.

### Credential injection on the wire

The machine reaches only its gateway, so every request to GitHub passes through it ([credential-gateway](credential-gateway.md)).
The agent sends the placeholder of a GitHub Connection, and the gateway replaces it with that Connection's real token.
It does so on the GitHub API, on github.com in the shape `git` expects, on the raw file host and on the upload host.
The same path lets `git clone` of a private repository work without any credential in the machine.
An agent can read whether a GitHub token is available, so a script can skip a request that would only fail.

## Guarantees

- Skill Origin is judged against the image on every read, never taken from the disk or the database.
- Reconciliation touches only copies whose content matches a shipped version, so it never overwrites or deletes the user's work.
- A skill the user deletes is never copied in again.
- The `agent-runtime` never holds a GitHub credential; the gateway adds it on the wire.
- Publish uses GitHub's REST API only and never runs `git push`.
- An upload never overwrites an existing Local Skill.

## Related

- [skills](skills.md): sources, installed refs, Skill Sets, publish records and fetch mode.
- [runtime-delivery](runtime-delivery.md): how skill-refs and credentials reach the agent.
- [github-connections](github-connections.md#several-github-accounts): several GitHub accounts on one agent.
- [credential-gateway](credential-gateway.md): how the gateway adds the GitHub token.
- [persistence](persistence.md): the threat model for the agent's disk.
