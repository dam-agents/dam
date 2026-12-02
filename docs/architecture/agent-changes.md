# Agent changes

Last verified: 2026-12-02

An agent often works in more than one git repository in one Session: its main checkout, worktrees, clones of other repositories and temporary clones.
The **Changes Panel** shows the git state of all of them, the way a pull request shows a diff.
agent-runtime owns everything on this page, because only the agent can read its repositories.
The panel only shows changes: it never stages, commits or reverts.

## How it works

The UI reaches agent-runtime over the agent's tRPC surface, which the api-server relays without reading.
The field-level contract is in [`packages/agent-runtime-api/`](../../packages/agent-runtime-api/).
The UI offers the panel only while the agent has a repository: an agent with no Change Set has no Changes tab.

### Change Sets

A **Change Set** is one worktree of one repository: the repository, the worktree's path and its branch.
The path is always shown, because two worktrees of one repository otherwise look the same.

agent-runtime finds repositories in two ways:

- It scans the working directory and the agent's home to a bounded depth, skipping dependency trees and the platform's reserved paths.
  A repository nested inside another is its own Change Set, and its files never count as the parent's changes.
- It adds every repository a Session committed or pushed in, wherever it is, `/tmp` included.

Every worktree git knows for a found repository is listed under it.

For each Change Set the runtime reports the size of its change against its **base**: the merge-base with the default branch, the same diff a pull request shows.
It also reports the commits ahead of that base and whether anything is uncommitted, untracked files included.
It links the branch's open pull request and where that stands: draft, waiting for review, approved, changes requested, merged or closed, and whether it has conflicts.
That lookup goes to GitHub through the agent's own GitHub connection, so the [credential gateway](credential-gateway.md) decides it like any call the agent makes.
An agent with no GitHub connection gets no link.

A diff compares a Change Set to its base, or to its last commit for the uncommitted part only.
Large diffs are cut, and the answer says so.
The runtime serves diffs only for Change Sets it found, so a caller cannot read an arbitrary directory.

### Freshness

The list stays fresh without polling.
While a viewer watches, the runtime watches the roots for new repositories, and each Change Set's git directory and top-level entries.
It never watches a whole working tree, since a dependency tree would cost one kernel watch per directory.
Every finished tool call is the second signal, and it covers edits by an edit tool and a shell command alike.
Each notice only tells the viewer to read the list again.

### Sessions and their repositories

agent-runtime records the repositories a Session worked in from one signal: the git commands that record work on a branch.
Those are a commit, a merge, a rebase, a cherry-pick and a push.
Edits are not read, because harnesses edit files differently and a shell command names no file, while a commit is the same on every harness.
A command that only reads, switches branches, failed, or pulls in work from elsewhere records nothing.

Every git process in the agent writes git's own trace to a file in a directory agent-runtime owns.
A file, not a socket, so a stalled reader never blocks a git command.
The runtime reads each file once its process has exited, keeps the command, the worktree, the outcome and the Session, and deletes the file.
The trace can hold a commit message or a credential passed on the command line, and the runtime never logs or keeps any of it.

The trace names the Session through an environment variable.
A terminal Session's processes carry the platform's own Session id.
A chat harness sets its own id on its shell commands, and each harness's runtime manifest names that variable, so a new harness needs no runtime change.
For a harness that sets none, a command links to the only Session running a turn, and to nobody when several are.

That record is per Session, survives a restart of the machine, and is bounded.
A Session's pull request is the open pull request of a branch that Session pushed, looked up on the remote the branch tracks.
It is looked up right after the push, and again when the Session's tool calls settle, so a pull request opened after the push is found too.
A commit alone links no pull request.
A link once found is kept, so a Session still links its pull request after the merge.
While someone watches the sessions list, the runtime reads again the state of the pull requests it shows, except merged ones.

### Badges

The sessions list shows a badge for each repository a Session has a pull request in, as `<repository> #<number>`.
A repository the Session only committed in shows no badge, since the tools an agent runs commit in repositories of their own.
A badge's color follows the pull request's state, from gray for a draft to purple once merged, and its tooltip names the state.
The sidebar's agent rows carry the same badges while the agent is awake ([home-feed](home-feed.md)).

The panel opens on the Change Set the Session committed in last.
It lists the Session's Change Sets first, then other repositories with changes, then clean ones.
When the agent commits in another Change Set, the panel stays where the user is and marks the other one.

## Guarantees

- The panel never stages, commits or reverts.
- A diff is served only for a Change Set the runtime found.
- The runtime never logs or keeps a git command line.
- A pull request lookup goes through the agent's own GitHub connection and the credential gateway.
- A Session links only a pull request whose branch it pushed.

## Related

- [sessions](sessions.md): the Sessions a record belongs to.
- [credential-gateway](credential-gateway.md): how the pull request lookup is authorized.
- [home-feed](home-feed.md): the sidebar's agent rows.
