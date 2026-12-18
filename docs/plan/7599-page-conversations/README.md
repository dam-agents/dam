# Page conversations

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/7599

## Goal

An interactive page talks to its agent blind today: it sends a prompt and gets nothing back.
With this feature a page can hold a conversation with the agent that published it.
The owner types in the page, sees the reply while the agent writes it, sees each step the agent takes, can stop the reply, and finds the conversation again after a reload.
The page gets no other access to the agent: it reads only its own conversations, and never a tool's result or the agent's thinking.

This plan covers the first rollout step only: an internal feature, for the artifact's owner, in the app, on a sealed page.

## Approach

The decisions are in the grilling log on the issue: https://github.com/dam-agents/dam/issues/7599#issuecomment-7771050130.
Read it before the first sub-issue.
The issue's body is older than the log; where they differ, the log is right.
The parts every sub-issue assumes:

- **A Page Conversation** is a Session that belongs to one interactive artifact, its owner and a name the page chooses.
  The platform picks it from those three, so page code never names another Session, and never the chat that is open beside the page.
- **A Session kind of its own.**
  Today's page Sessions (`SessionType.Artifact`) are unattended for their whole life: the runtime drops their tool approval setting, and the api-server's own client answers every permission prompt with no.
  An approval can never wait in them.
  So a Page Conversation is a new Session type with a key prefix of its own, and it behaves as an attended chat.
  The blind `sendPrompt`, also with a `conversation`, keeps its own Sessions and does not change.
- **The owner, in the app, only.**
  A viewer on a share link, a snapshot and a past version get a refusal with a reason, never a silent timeout.
  An Agent Editor of a Shared Agent can open Sessions on the agent, but never a Page Conversation: only the owner starts one (sub-issue 01), only the owner's Sessions are found (02), and only the owner's prompts reach one (04).
- **Sealed pages only.**
  A conversation opens only when the artifact's owner has the internal feature `sealed-artifacts` on, because an unsealed page can send what it reads to any server.
  Only the server knows whether a page is sealed, so the server decides whether a conversation may open.
- **The app follows, the page is told.**
  The app follows the Session over its own ACP connection, as its chat does, and passes on to the page only what a page may read.
  Page code is untrusted, so that filter is the security boundary of this feature: one pure function, with tests.
- **What a page reads**: the owner's messages as typed, everything the agent writes, each step's title, kind and status, the queue and the turn's state.
  Never thinking, a tool's input or result, a verdict, or the platform's own tagged blocks in a prompt.
- **The browser sends.**
  A message from the page goes into the Session as an ordinary chat prompt from the owner's browser, so the queue, steering, Send Records and the Sender stamp work as in every chat.
- **An approval waits.**
  The page is told that the reply waits, and the app shows a notice outside the page with a way to the Session.
  The page never answers an approval.
- **No new limit.**
  The agent's spend limit alone stops a page that sends by itself.
- **Reading wakes the agent.**
  The history lives in the agent's machine, so opening a conversation wakes a sleeping agent, as a page's request does.
- **The page draws the chat.**
  The platform gives operations, not a ready chat.

Architecture pages this touches: [interactive-pages](../../architecture/interactive-pages.md), [sessions](../../architecture/sessions.md), [session-loading](../../architecture/session-loading.md), [channel-turns](../../architecture/channel-turns.md), [features](../../architecture/features.md) and, once it is on `main`, the sealed pages page.

### Sealing is not on `main` yet

This branch starts from `main` and holds only the plan.
The feature needs the sealing change of https://github.com/dam-agents/dam/pull/7600: `sealedArtifactsOnFor` in `packages/api-server/src/bootstrap.ts`, the `sealed` dependency of the artifact library service, and the shell with its message relay in `viewer/renderer.ts`.
Merge `main` into this branch after that pull request lands, before sub-issue 02.

### The contract between the app and the page

Sub-issues 03 and 04 both build against this, so it is fixed here.
It lives in a new file, `packages/api-server-api/src/modules/artifact-library/conversation.ts`, with zod schemas beside the existing ones in `prompt.ts`.

The page calls, as `artifact.conversation` messages answered with `artifact.response` like `artifact.request` today:

| `op`      | Input                           | Answer                                                             |
| --------- | ------------------------------- | ------------------------------------------------------------------ |
| `open`    | `conversation`                  | `messages`, `steps`, `queue`, `state`, `older` (a cursor or null)  |
| `send`    | `conversation`, `text`          | `promptId`, `queued`                                               |
| `history` | `conversation`, `before`        | `messages`, `steps`, `older`                                       |
| `stop`    | `conversation`                  | nothing                                                            |
| `close`   | `conversation`                  | nothing                                                            |
| `list`    | none                            | `conversations`: each with `name` and `updatedAt`                  |

A refusal is `ok: false` with a `reason`: `feature-off`, `not-sealed`, `share-link`, `snapshot`, `past-version`, `agent-gone`, `agent-unreachable`, `spend-limit`, `profile-unavailable`, `too-many-open` or `invalid-request`.

The app pushes, as `artifact.conversation.event` messages that name their `conversation`:

- `message`: `id`, `role` (`user` or `agent`), `text`, `streaming`, `at`.
  A later event with the same `id` replaces the earlier one.
- `step`: `id`, `messageId`, `title`, `kind`, `status` (`pending`, `running`, `done`, `failed` or `cancelled`).
- `queue`: the waiting messages, each with `promptId` and `text`.
- `state`: `idle`, `working`, `waiting-approval`, `failed` or `stopped`.

`conversation` follows `ARTIFACT_PROMPT_CONVERSATION_PATTERN` and `text` is at most `ARTIFACT_PROMPT_MAX_LENGTH` long.

What a page author writes:

```js
const chat = platform.conversation("main");
chat.on("message", (m) => render(m));
chat.on("step", (s) => renderStep(s));
chat.on("state", (s) => showState(s));
const { messages, older } = await chat.open();
await chat.send("Why did revenue drop in March?");
chat.stop();
const all = await platform.conversations();
```

## Sub-issues

| #   | Title                            | Scope                                                                                              | Depends on |
| --- | -------------------------------- | -------------------------------------------------------------------------------------------------- | ---------- |
| 01  | The feature and the Session kind | The internal feature, the new Session type, the rule for when a conversation opens, the glossary   | —          |
| 02  | Open and list                    | The server finds or creates the Session for a page, a name and the owner, and lists a page's own   | 01         |
| 03  | The follower                     | The app follows one Session outside the chat view; one function decides what a page may read       | 01         |
| 04  | The page's operations            | `window.platform` gets the new calls, the app serves them, every other place refuses with a reason | 02, 03     |
| 05  | Publish check and agent guidance | The publish check knows the calls; the agent's skill explains them with one full example           | 04         |
| 06  | Docs                             | Architecture pages, the features list, the QA profile                                              | 01–05      |

```mermaid
graph LR
  01 --> 02 --> 04
  01 --> 03 --> 04
  04 --> 05 --> 06
```

## Conventions & glossary

- **Page Conversation**: a Session that belongs to one interactive Artifact and its owner, picked by the platform from the page and a name; the only Session a page can read.
  **Follower**: the app's code that follows one Session outside the chat view.
  **Page events**: what the app passes on to the page.
- The feature's id is `page-conversations`, shown as "Page conversations".
- Apply `/typescript-engineering` for server-side TypeScript and `/react-ui-engineering` for `packages/ui`.
- Build, check and test only through `mise run`; never call `pnpm`, `helm` or `kubectl` directly.
- Before any code comment, follow `docs/guidelines/comment-guidelines.md`, and run `mise run check:comment-types` after changing code.
- Never hardcode the brand; user-visible text goes through `getBrand()`.
- In Markdown, each sentence of prose is on its own line; `mise run fix:markdown` applies it.
- **Spec.**
  The Rules and Examples go in a new capability file, `packages/e2e/acceptance/features/artifacts/page-conversations.feature`, written per `docs/guidelines/acceptance-criteria.md`.
  Each sub-issue adds its own Rule and Examples in the same commit, so the branch stays green.
  An Example that the suite's mock agent cannot drive, such as one that needs a step that asks for approval, is tagged `@skip` with a comment that says why.
- **New tests.**
  The plan asks for new unit tests in one place: the page events function of sub-issue 03.
  It is the security boundary, it is pure, and a mistake in it is invisible in a manual run.
- **Web UI proof.**
  The pull request carries a recording of a chat in a page in the running app, and a screenshot of the notice for a waiting approval.

## Whole-feature smoke test

On the local cluster (`cluster-ops` skill), signed in as a user with an agent, with **Sealed artifacts** and **Page conversations** on:

1. Ask the agent for an interactive page with a chat, built with `platform.conversation`.
2. Open the page in the Artifacts library and send a message: the reply grows while the agent writes it, and each step shows its title.
3. Send a second message while the reply runs: the page shows it as queued, then it runs.
4. Stop a reply: the page shows it as stopped.
5. Reload the page: the conversation is there again.
6. Open the Session from the session list: it holds the same messages, and it is not the chat that was open beside the page.
7. Ask for something that needs an approval: the page says that the reply waits, the app shows the notice outside the page, and answering in the Session lets the reply go on.
8. Turn **Sealed artifacts** off and open the page: the page says that chat needs a sealed page, and its blind buttons still work.
9. Share the page with a second user and open the share link as them: the page says that chat is not available there.
10. Make the page public and open the link signed out: the snapshot shows, and the chat says it is not available.

## Delivery

Each sub-issue is one atomic commit.
The whole feature lands as a single PR for https://github.com/dam-agents/dam/issues/7599.
