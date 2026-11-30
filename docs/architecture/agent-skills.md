# Agent Skills

Last verified: 2026-11-30

## Overview

This page owns the in-agent half of skills: which skill files sit on one agent, where each of them came from, and how they are mutated.
The catalog half — which sources are connected, which skills are installed where, and what was published from which agent — is owned by [skills](skills.md), which also holds the flows that drive this side.

agent-runtime owns the files and nothing else.
It scans a source, materializes a skill into the configured paths, walks the disk to enumerate what is there, and publishes a local skill upstream; it never reasons about catalogs, drift, or which user owns what.
Every call arrives from the api-server over the harness port, and every credentialed request to GitHub leaves through the paired gateway pod — the only place a token exists.

## Concepts

### Local Skill

A **Local Skill** is a directory present in some Skill Path on the machine, regardless of how it got there — installed from a Source, authored in place, uploaded, seeded from the image (and managed per skill thereafter — [Image-Skill Lifecycle](#image-skill-lifecycle)), or copied in by an Agent Kind's Install Command.
The agent's runtime reports them; splitting them into installed and standalone, and reconciling that against the catalog, happens on the [api-server side](skills.md#skill-installed-skill-ref-local-skill).

A Local Skill's name **on the wire is its frontmatter `name:` when it has one**, and the runtime resolves that name to a directory: exact `<skillPath>/<name>` first, then the first directory whose frontmatter `name:` matches, first-wins in Skill Path order.
Write Local is what makes the two diverge — it writes a slug directory and forces the frontmatter name to the confirmed display name — so every name-keyed operation goes through the shared resolver rather than treating the name as a directory.
Because Publish reads through the same resolver, a Local Skill whose frontmatter name differs from its directory is publishable.
Read Local returns the resolved directory basename alongside the files, so a caller names a download from the on-disk identity instead of re-slugging the display name.

### Skill Path

An absolute directory inside the agent, from which the harness reads skills — the `skill-ref` driver's `paths` in the agent's runtime manifest.
The agent-runtime resolves it for both install and the read-side views (listLocal / publish); the api-server never passes paths over the wire.
Every image inherits the default path declared in the base [`runtime-manifest.yaml`](../../packages/agents/base/rootfs/app/runtime-manifest.yaml).

Each harness image symlinks its harness-native skills dir onto that canonical store — the link ships in the harness's image tree ([`packages/agents/`](../../packages/agents/)) — so the harness reads from its own conventional path while the manifest stays harness-agnostic.
An install therefore writes once on disk regardless of harness, and no per-agent manifest override is needed.

Install writes the skill directory into **every** configured Skill Path; uninstall removes it from all of them.
Scanning the disk for Local Skills walks every path in order and dedupes by directory name (first found wins).

### Skill Origin

Every Local Skill carries a **provenance** verdict, judged by the agent-runtime at read time.
The reference is the set of **pristine roots** in the image — exactly two sanctioned locations, both immutable and always inside the agent, so origin classification consults no build-time manifest and no on-disk marker (a marker was tried and reverted — third-party baked skills aren't ours to stamp, and the machine's disk is agent-writable anyway):

1. the **pristine workspace copy** — the workspace payload inside the image, whose skills [image-skill reconciliation](#image-skill-lifecycle) seeds onto the disk and keeps at the shipped version while untouched (the whole-workspace first-boot seed covers everything that isn't a skill), and
2. the **staged-skills dir** — the one place images put system skills that must *not* reach every agent, either copied onto the disk at create by an Agent Kind's Install Command or invoked in place from the image path and never copied ([case-studies](case-studies.md)); the shared constant lives in the agent-runtime contract package.

This is a deliberate convention, not a growing list: an image-shipped skill anywhere else will misclassify as user-authored, so new features ship their skills through one of these two locations.

A Local Skill whose directory (with a `SKILL.md`) also exists in a pristine root is **system** when the content hashes match, **system-modified** when they differ (the user edited it, or a template upgrade moved the image ahead of the seeded copy); one with no pristine counterpart is **user**.
Identity is the directory name — the same identity install and dedupe key on.
A local copy that cannot be hashed (unreadable file, deletion racing the listing) degrades to system-modified rather than failing the listing.
The verdict is what lets a reader separate what the user authored from what the image shipped, and it is the gate the api-server publishes behind: it refuses to publish **any** image-shipped skill, modified or not — divergence (a user edit, or an image upgrade) doesn't transfer ownership, so the gate cannot be disarmed by editing a file or by a routine image bump.
A skill tracked as an Installed Skill Ref is exempt from that gate: install overwrites its directory, so it always diverges from a same-named baked copy, and it is governed by its Source relationship — publish back to the source keeps working.
An agent whose runtime predates origin classification reports no origin, which readers treat as user — the pre-provenance behavior.

A skill the image once shipped and no longer does also has no pristine counterpart.
An untouched copy of it is removed by [image-skill reconciliation](#image-skill-lifecycle) on its next pass; an edited copy reads `user` **by decision**: once the image stops shipping a skill, what remains of an edited copy is the user's derivative work, publishable like anything else the user wrote.

Some image-shipped skills exist to make a platform feature usable.
Naming those apart from the image's own built-ins is a reading over this verdict, owned by the catalog side — see [Platform Skill](skills.md#platform-skill).

### Image-Skill Lifecycle

Image-shipped skills are managed per skill, not per machine: a local copy whose content matches a version the platform ever shipped is the platform's — seeded once per machine, overwritten when the image ships a newer version, deleted when the image stops shipping the name — and the moment it diverges it is the user's, never touched again.
Three pieces carry that rule:

- The **Shipped-Skill Manifest** — the append-only content-hash history of every skill version any platform image ever shipped, baked into every image from one repo-wide file ([`dam-skill-manifest.json`](../../packages/agents/base/rootfs/usr/local/share/dam-skill-manifest.json)).
  Changing or adding an image skill requires appending its new hash (`mise run fix:skill-manifest`), enforced by a repo check; removal needs nothing, since the removed version's hashes are already history.
  In-image and immutable, it extends the pristine-root property: the disk is never trusted to say what the platform shipped.
- The **Seed Ledger** — a per-machine record of which shipped skill names have been seeded, so each is copied into the Skill Paths exactly once and a skill the user then deletes is never resurrected.
  Retiring clears the entry — the platform's own removal must not count as the user's — so a skill re-shipped after retirement seeds again.
  It sits on the agent-writable disk, which is safe because it only ever suppresses copies of image content.
  Only pristine-workspace skills seed; staged skills never do.
  The whole-workspace first-boot seed ([persistence](persistence.md)) stays for everything that isn't a skill.
- **Reconciliation** — runs when the agent applies a runtime-channel snapshot, and once at boot from the install driver's persisted set, because an image-only upgrade delivers no snapshot.
  A local skill whose hash appears in the manifest is updated or removed as above; anything else — including a copy that cannot be hashed — is left alone.
  A skill tracked as an Installed Skill Ref is exempt: its Source governs it.
  `PLATFORM_IMAGE_SKILL_RECONCILE=off` disables the whole pass on an agent, and the pass degrades to a logged no-op on its own when an input is missing: an image with no readable Shipped-Skill Manifest, or an agent whose runtime manifest yields no pristine workspace root distinct from the Skill Paths, leaves image skills unmanaged; a corrupt Seed Ledger heals in place — the next pass records every currently-shipped skill as already seeded without copying anything, so nothing the user deleted can resurrect, at the cost that a skill first shipped while the ledger was corrupt never auto-seeds on that disk.

## The service

Lives in [`packages/agent-runtime/src/modules/skills/`](../../packages/agent-runtime/src/modules/skills/).
Exposes a Bearer-authenticated tRPC surface (`install`, `uninstall`, `publish`, `scan`, `listLocal`, `readLocal`, `readSkillFile`, `writeLocal`, `deleteLocal`) over the harness port; the api-server is the only caller.

Six responsibilities:

- **Install** — fetches the source at the requested `version`.
  For GitHub URLs, uses the REST tarball endpoint.
  When the api-server marks the skill-ref `fetch: "directory"` (the agent's egress denies the archive but allows the source's [path](skills.md#skill-source), see [Fetch mode](skills.md#fetch-mode)), it fetches only that directory instead, through the Contents API (`GET /repos/{owner}/{repo}/contents/{path}/<name>?ref={version}`, recursively), and writes the files into the temp dir at the same repo-relative path, so resolution and `contentHash` are the same as for a tarball.
  It fetches the whole `path` only when `path` itself is the skill directory.
  The Contents API does not traverse symlinks, so the directory fetch resolves a symlinked path or skill directory to its target inside the repository and writes the files at the link's place, as the tarball's realpath resolution does.
  It skips file symlinks and submodules, and fails with `SourceFetchFailed` when a file is over the pinned read's cap or the fetch needs too many requests; it never falls back to the tarball the egress denies.
  Both GitHub fetches go anonymous first and retry authenticated on 404, to distinguish "not found" from "private"; for everything else, shallow-clones via `git`.
  The paired gateway pod injects the owner's GitHub token on the wire when the request hits `api.github.com`.
  A grant rolls that pod, so a read that fails before GitHub answers is tried again with a doubling delay for about 15 s before it reports `UpstreamUnreachable`.
  Nothing is replayed after GitHub answers with a status, and a write is never replayed at all, since it may have landed.
  Resolves the named skill's directory from the source's `path/<name>/` when a [path](skills.md#skill-source) is set — or, when that path is itself a skill directory, from the path itself, and then only for the skill it actually holds — else by walking the [Source Roots](skills.md#source-roots) in order (then top-level).
  Resolution follows a symlink-aliased root to the **real directory** — the copy must materialize files, never a link into the throwaway clone — skipping a candidate that resolves outside the clone and refusing a skill directory that is still a symlink.
  Copies the directory into every configured Skill Path, and returns the deterministic `contentHash`.
- **Scan** — same fetch path at the source's HEAD commit, including the directory fetch when the scan request carries `fetch: "directory"`, which reads HEAD from the default branch's ref rather than the commit; enumerates skills from the source's `path` exclusively when set — the directory itself when it holds a manifest, together with the skills one level below it, failing by name when neither answers — else across the [Source Roots](skills.md#source-roots) (union, deduped by name, top-level fallback); parses frontmatter, and returns a scanned skill for each.
  Reporting `dir` is what lets a private source's preview read one pinned file instead of re-resolving the name against the repo on every open.
- **Read Skill File** — one skill's `SKILL.md` at a pinned commit, via the GitHub Contents API against the `dir` the scan reported.
  **Authenticated by default**, which is the whole point: the gateway's injection is on the hot path, so a repo the api-server can only 404 on resolves here.
  No repo download, and the decoded file is size-capped like the api-server's own pinned read.
  It refuses a `dir` that would escape the repo tree, reusing the runtime's single copy of that check.
- **Publish** — REST-only.
  Reads the local skill from disk (size-capped per file and per skill), creates blobs + tree + commit + branch + PR via the GitHub REST API under a platform-attributed author.
  Files land under the source's [`path`](skills.md#skill-source) subdir when set (so the same source's subdir-exclusive scan finds the published skill), else under `skills/`.
  The branch name is a timestamped, ref-safe slug of the skill's name — a Local Skill's name is a display name, and git refnames forbid spaces.
  There is no `git push`.
- **Write Local** — validates and materializes user-uploaded Markdown as standalone Local Skills (one skill per file).
  Each file lands as `<slug>/SKILL.md` in every configured Skill Path, with frontmatter `name:` forced to the confirmed display name (synthesized when absent).
  Enforces the same size caps as the read side and rejects the whole batch (before writing anything) on any collision — a slug/directory clash or a display-name clash with an existing Local Skill — so an upload never clobbers an installed or in-place-edited skill.
- **Delete Local** — removes a Local Skill's directory from **every** configured Skill Path.
  Imperative, unlike uninstall: install/uninstall flow declaratively off an `agent_skills` row that a standalone skill by definition **lacks**, so the driver would have nothing to reconcile.
  A name that resolves to no directory is a no-op, not an error.

When gh credentials arrive over the runtime channel — a `GH_TOKEN` env, or gh's own multi-account hosts file when the agent holds several GitHub accounts ([github-connections](github-connections.md#several-github-accounts)) — the agent-runtime reacts by running `gh auth setup-git` once the contributions that carry them are applied, and again only when they change, so a private-repo `git clone` invoked from inside the machine also routes through `gh` (and therefore through the gateway pod's credential injector) instead of stalling on a username prompt.
The setup settles before the events of the same delivery run, so a workspace seed or install command that arrives with an agent's first grants already finds git pointed at gh.
It deliberately does not run at boot, where credentials aren't available yet.

## Credential injection on the wire

Agent-runtime never holds a real GitHub token.
The paired gateway pod performs the swap:

1. A machine reaches its gateway under `<agent>-gateway`: a harness honours `HTTPS_PROXY`, and a client that keeps no proxy setting sends its TLS to the same address, because every name the machine resolves is answered with it.
   The machine's egress allowlist admits no other address, so credential injection is enforced by the guest's own network and the runner's policy, not by the agent honoring an env var.
   `SSL_CERT_FILE` points at the cluster-issued MITM CA so TLS termination on the gateway succeeds ([security-and-credentials](security-and-credentials.md)).
2. Envoy renders **four** host-specific filter chains for one GitHub OAuth Secret ([issue #219](https://github.com/dam-agents/dam/issues/219)).
   One Secret, four chains, two auth shapes; the Secret carries a per-host SDS file (`host-<sha8>.sds.yaml`) for each chain to read:
   - `api.github.com` — `Authorization: Bearer <token>` (REST/GraphQL API).
   - `github.com` — `Authorization: Basic base64("x-access-token:<token>")` (the HTTP Basic shape `git` over HTTPS expects, so private `git clone` / `git fetch` / `git push` work with no credential helper).
   - `raw.githubusercontent.com` — `Authorization: Bearer <token>` (private raw-file fetches).
   - `uploads.github.com` — `Authorization: Bearer <token>` (the images and videos `gh --attach` uploads into an issue, a pull request or a comment).
3. agent-runtime sends the token placeholder the agent holds — `GH_TOKEN`, or the active account in gh's hosts file when several GitHub accounts are granted — and Envoy swaps in the credential of the Connection it names.

If the user has not connected GitHub, no Secret exists and the request leaves authenticated only when the agent has supplied its own token.
The agent runtime exposes `PLATFORM_GH_TOKEN_AVAILABLE=true|false` so wrapper scripts can short-circuit instead of making a 401-eliciting request first.

Since credential env moved to the runtime channel, the flag is derived inside the agent from the reconciled env rather than stamped on it by the controller: `GH_TOKEN` present, or the platform's own statement of availability, which it delivers when several GitHub accounts replace the env with gh's hosts file.
It therefore inherits the channel's best-effort first-spawn semantics: on a first boot it reads `false` until the first env snapshot arrives, then flips to `true` on the harness respawn that follows.
A wrapper that short-circuits on `false` may do so during that boot window — treat it as "not yet known," not "permanently absent."

The same path lets `git clone` of a private repo work without any credential being mounted into the machine.

## Invariants

- **Origin is judged at read time against the image, never recorded as authority.** Nothing on the disk or in Postgres is ever *consulted* to decide provenance — the pristine image copy is the only reference, so it works retroactively on every existing agent and survives the machine's disk being adversarial ([persistence § threat model](persistence.md)).
  The dated snapshot a stopped agent serves carries the verdict from the last live read purely so the panel can group what it shows; the next read re-judges from the image and replaces it.
- **Reconciliation touches only byte-matched copies.** Image-skill reconciliation acts only when a local skill's content hash appears in the Shipped-Skill Manifest — never on a name match — so it can never overwrite or delete user work, and a retired name is never banned from reuse.
- **agent-runtime never holds a GitHub credential.** Every authenticated GitHub call leaves the agent unauthenticated; Envoy in the paired gateway pod injects the owner's OAuth token from a K8s Secret on the wire.
  A compromised machine cannot exfiltrate that token because it is never mounted there — only the gateway pod — and the machine's egress allowlist admits no route to GitHub other than through that gateway.
- **Publish is REST-only.** No `git push` on the publish path.
  `git` is used only for cloning non-GitHub sources during install and scan, and that path also routes through the gateway pod's credential injector.
  That `git` runs with the agent's runtime env, as a workspace seed does ([runtime-delivery](runtime-delivery.md)), so it carries the Connection placeholder that makes the gateway inject a credential on an agent that requires addresses.
