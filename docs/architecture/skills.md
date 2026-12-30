# Skills

Last verified: 2026-12-21

A **skill** is a directory with a `SKILL.md` manifest, which names and describes it, and the files beside it.
DAM does not interpret skills: it carries them from external git repositories to the agent's disk, where the harness reads them.
This page is the api-server side: which sources an owner connected, which skills each agent has installed, and what each agent published.
The files inside the agent are on [agent-skills](agent-skills.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/skills-install.dark.svg">
  <img src="../diagrams/skills-install.light.svg" alt="Numbered steps: the owner installs a skill, the api-server records it and pushes the desired state, and the agent-runtime fetches the archive through its gateway and writes the skill">
</picture>

## How it works

The api-server keeps the catalog in Postgres and never touches an agent's files.
Everything on the disk goes through the `agent-runtime`, and every request to GitHub with a credential leaves through the agent's gateway.

### Skill Source

A **Skill Source** is an external git repository that holds skills; there is no catalog hosted by DAM.
There are three kinds, merged into one list:

- A **user source**, which an owner adds and removes.
- A **system source**, which the operator declares for the whole install in the chart values; nobody can delete it.
- A **template source**, declared on a Template and shown read-only on every agent made from it.

A source is a repository and an optional **path** inside it.
One repository can be several sources, one per path.
A repository URL is brought to one canonical form before it becomes a source, so one repository written two ways cannot register twice.
A link to a branch or a directory gives the directory as the path; the branch is ignored, and the product says so.

An owner can **hide** a source on one agent, whatever its kind, unless the agent has a skill installed from it.

### Source Roots

A scan reads a repository's skills from fixed **source roots**: `skills/`, then `.claude/skills/`, then `.agents/skills/`.
It takes the union of all of them, one level deep, and keeps the first skill of each name.
The top level counts only when no root holds a skill.
A source with a path reads only that directory, and a path that is itself a skill counts as one.
Both scanners and the installer share this rule, so they never disagree.

### Skill, Installed Skill Ref, Local Skill

A **Scanned Skill** is what a scan reports: the skill's name, a version that is the source's head commit, and a **content hash** of its directory.

An **Installed Skill Ref** records that one skill from one source is installed at one version on one Agent.
An install is declarative: the api-server records the ref and pushes the agent's desired state, and the agent fetches the skill ([runtime-delivery](runtime-delivery.md)).
An agent holds a skill name from one path of a repository at a time.
A ref names its source by the source's canonical URL, however the request writes it.
So an update replaces the ref, and an uninstall removes it.

A **Local Skill** is any skill directory on the agent's disk, however it got there.
The api-server sorts Local Skills into two groups:

- **Installed**: tracked by a ref.
  **Drift** shows when the ref's content hash differs from the source's latest scan.
- **Standalone**: on the disk but not tracked, such as a skill written in the Files panel, uploaded, or shipped in the image.

The disk is the truth for what is installed.
Each read of the agent's skills drops refs whose directory is gone, once the agent has applied its current state.
While the agent sleeps, the read serves the last list it recorded, dated and marked as a snapshot.

### Skill Publish Record

An owner, an editor of the Agent, or the Agent itself can **publish** a Local Skill to a GitHub source as a pull request.
For a [Restricted Agent](restricted-agents.md#what-only-a-person-publishes), only a person signed in can.
The Agent's own machine opens it, through its gateway with the GitHub access the Agent holds.
A **Skill Publish Record** logs each publish, and its skill shows a badge with the pull request's state.
The Agent's machine reports the pull request, so the record keeps its address only as one of that source's repository.
A background job reads that state, and a merged or closed state is final.
The job asks GitHub anonymously first, then a running agent of the owner, and never wakes a sleeping agent for a badge.
A merged standalone skill can be handed to its source, which turns it into an Installed Skill Ref.

### Platform Skill

A **platform skill** is one the platform ships to make one of its features usable.
It must match the image, by [Skill Origin](agent-skills.md#skill-origin), and its name must be in a fixed list in code.
Both are needed: a user's skill with a listed name does not match the image, and the image also ships skills of its own.
The Skills page shows platform skills as a group with their feature, and offers no edit or delete for them.

### Skill Set

A **Skill Set** is an owner's named selection of skills, so a new agent does not need its skills picked again from memory.
Each entry is a repository and a skill name, with no version: applying a set installs what the source serves today.
Applying a set only adds: it installs what is missing, never uninstalls, and leaves a skill already installed at its revision.
An entry it cannot apply comes back with a reason, and the rest still apply.
A [starter kit](starter-kits.md) installs its external skills through the same apply.

### Scanning

A public GitHub source is scanned by the api-server, from GitHub's public archive, with no credentials and no agent.
Any other source is scanned by the agent, which reaches the repository through its gateway; a sleeping agent is woken for it.
The scan that answers also says whether the repository is public.
Scans are cached for a short time; a credentialed scan is cached per agent, because each agent holds its own grants.
Every failure comes back as one of a closed set of named reasons, such as a missing GitHub Connection or a repository outside the grant.
A scan of a public archive refuses two links in a source.
It never unpacks a hard-link entry, and it never reads a `SKILL.md` that is a symbolic link.
It also bounds everything it reads, the manifests and the files it hashes, to the same limit as the unpacked archive.

A preview of a skill reads its one `SKILL.md` at the commit the list showed.

### Fetch mode

An agent may be denied a whole repository but allowed one directory of it, such as a test agent that must not read the product's code.
The api-server checks the agent's egress rules for each skill from GitHub.
If the archive is allowed, the agent fetches it.
If only the source's path is allowed, the agent fetches just that directory.
Otherwise the install is refused, with a message that asks for a path the agent may read.
A change to the agent's egress rules delivers its skills again in the new mode.

### Skill commands

An agent lists sources, lists a source's skills, installs, uninstalls and publishes with the `dam skill` commands of the [CLI](cli.md).
With its own key it changes only its own skills and reads those of its sub-agents; the platform refuses any other Agent.
In chat, a `/` at the start of a line lists the commands the harness reported.
On a harness that runs skills as commands, it lists the agent's skills too.

## Guarantees

- The api-server never touches an agent's files; every change on the disk goes through the `agent-runtime`.
- Only the gateway adds a GitHub credential; the agent and the api-server send placeholders or ask anonymously.
- The disk is the truth for installed skills, but a ref is dropped only after the agent has applied its current state.
- Applying a Skill Set or a kit's skills never uninstalls anything.
- An image-shipped skill is never published, edited or not.
- A skill call is allowed by the role its caller holds on the Agent it names; an Agent's own key changes only its own skills.
- Every install, uninstall, upload, delete and publish is written to the security log, one line per skill.
- Sources and Skill Sets belong to the owner and outlive any agent; an agent's refs and records go with it.

## Related

- [agent-skills](agent-skills.md): the files on the agent, Skill Paths and Skill Origin.
- [runtime-delivery](runtime-delivery.md): how a skill-ref reaches the agent.
- [github-connections](github-connections.md): the GitHub account an agent reads private sources with.
- [starter-kits](starter-kits.md): kits that install external skills.
- [persistence](persistence.md): where Application State lives.
