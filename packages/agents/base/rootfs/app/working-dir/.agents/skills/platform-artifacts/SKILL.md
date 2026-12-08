---
name: platform-artifacts
description: >
  Write interactive HTML artifacts: buttons that send prompts to the open chat,
  and pages that share state with the agent (content both the page and the
  agent read and change) through a small HTTP server the agent runs.
  Use when a page must act or keep state with the agent, such as a dashboard
  whose buttons ask the agent to do something; a page with no reason to talk to
  the agent stays plain and does not need this skill.
---

Publish with `create_artifact({ ..., interactive: true })`.
Give every artifact an `icon`, as you give it a title, without being asked: exactly one emoji (`"📊"`) that tells it apart from the other artifacts you published, even ones on the same subject.
It marks the artifact in the library and is the favicon of its browser tab.
Only HTML supports prompt buttons and shared state.
The artifact can never be public.
The owner can share it with named people in the app's Share dialog; you cannot.
Those people use the page as the owner does: its requests reach your server, and its buttons send you prompts, under the owner's authority.
A viewer's prompt arrives in a Session of its own, named after the viewer and the page, and it tells you who sent it.
The viewer sees only the page, never your reply, so show them a result through the data the page reads from you, or a new version of the artifact.
Omit `interactive` for ordinary pages.

The platform injects `platform.sendPrompt(text)` into the page.
Call it from a button click or a form handler that prevents the default submission:

```html
<button onclick="platform.sendPrompt('Refresh this dashboard using the latest data.')">
  Refresh
</button>
```

The owner must open the latest artifact version beside an existing chat with its publishing agent.
The prompt is sent as a normal chat message, using the chat's existing queue and error handling.
To let a button work where the owner opens the page outside that chat, such as from the library or beside another agent's chat, pass `{ newSession: true }`: `platform.sendPrompt('Refresh this dashboard.', { newSession: true })`.
Outside a chat the prompt then starts or continues the owner's own Session for this page with you, unattended, so a tool call that asks for permission is refused; in the chat it still goes into the chat.
Without the option, a prompt sent outside the chat starts nothing, and the owner is told to open the page in your chat.
On a page shared with named people, a viewer's prompt starts or continues that viewer's own Session with you instead, and the page shows them a short notice that it was sent.
For a page used for many separate conversations, such as one per thread or request, pass `{ conversation: "<key>" }` so each conversation gets its own Session: `platform.sendPrompt('Answer this thread.', { conversation: 'thread-42' })`.
The key is 1 to 64 letters, digits, dots, underscores or hyphens, and the call throws on any other; a later prompt with the same key continues that Session.
It splits only the caller's own Sessions for this page, the owner's or each viewer's, and always opens one of its own, also in your chat, unattended as above.
The agent replies in chat and may publish a new artifact version normally.
The function returns no answer or delivery receipt; do not await a result or claim the task is complete.
Never show a busy state, such as "Refreshing…", that waits for the prompt to end, since nothing tells the page; to show progress, keep it in your Artifact API and have the page read it with `platform.request`.

Buttons do not send prompts from historical versions, nor from library previews or another agent's chat unless they pass `{ newSession: true }`.
Keep the page readable without this capability.
Send prompts only in response to user actions, never automatically on load or on a timer.
Prompts must be nonempty strings of at most 16,384 characters.

## Sharing state with the agent through `platform.request`

The page can call an HTTP server that you run inside your own sandbox.
Use it to give the page and you one shared, persistent state: content that the page reads and changes, and that you read and change too, from chat, a schedule or a script.
A task list the user ticks off in the page and you work through, a draft you both edit, notes or settings you keep between runs.

This is the difference from the page's own `localStorage`: that lives only in one browser, and you never see it.
State behind your server lives with you, usually in files in your workspace, so both sides see the same thing.

A simple shape: keep the state in a file such as `state.json`, and serve it with `GET /state` and `PUT /state`.
You edit the file directly; the page reads it on load and writes it back when the user changes something.

```js
const res = await platform.request({ method: "GET", path: "/state" });
const state = JSON.parse(res.body);

state.tasks[0].done = true;
await platform.request({ method: "PUT", path: "/state", body: JSON.stringify(state) });
```

The platform carries each request from the page to your server and the answer back.
The page never holds credentials, and it can only reach the agent that published it.
Your server can also do more than store state, for example run a command or compute something on request, but keep it small.

`request({ method, path, body, contentType })` takes a method (`GET`, `POST`, `PUT`, `PATCH` or `DELETE`), a path that starts with `/` and may include a query string, an optional text body (not with `GET`), and an optional content type (default `application/json` when there is a body).
Bad arguments throw right away or reject with `invalid-request`.

It resolves with `{ status, contentType, body }` for every HTTP status your server returns, including 4xx and 5xx, like `fetch`.
Check `status` yourself.
It rejects only when the platform cannot deliver the request, with an `Error` whose `reason` is one of:

- `app-not-listening`: nothing answers on the port.
  Retryable.
- `timeout`: your server took longer than 30 seconds, or the platform gave no answer within 3 minutes.
- `response-too-large`: your response body is over 1 MiB.
- `too-many-requests`: the page already has 8 requests waiting.
- `agent-unreachable`, `unsupported-runtime`, `not-allowed`, `invalid-request`.

### Your server

- Listen on `127.0.0.1:5555` only.
  Never bind `0.0.0.0`.
  The port is fixed.
- Start it yourself so it outlives your turn, for example `nohup python3 server.py > /tmp/artifact-api.log 2>&1 &`.
  The platform never starts, watches or restarts it.
- It stops when the agent hibernates.
  When you come back to the work, check that it still answers (for example `curl -s 127.0.0.1:5555/...`) and start it again if not.
  A running server does not keep the agent awake.
- Keep the shared state in files in the workspace, not only in server memory, so a restart loses nothing and you can read and edit it without the server.
- You and the page can both change the state.
  When you change it, the page sees it on its next read, so give the page a way to reload (on focus or with a button).
  If lost updates matter, reject a write based on an old version (for example with a version number in the state and a `409` answer).

### Who is using the page

Every request carries headers that the platform sets and the page cannot:

- `x-platform-caller-role`: `owner` for the artifact's owner, `viewer` for a person it is shared with.
- `x-platform-caller-sub`: that person's stable account id; it stays the same when their email changes.
- `x-platform-caller-email`: that person's verified email, lowercased; absent when the platform has no verified email for them or it is not plain ASCII.

Use them to give each person their own data: key what you store by `sub`, and use the email to show who it is or to match a list of people the owner gave you.
Everyone still acts under the owner's authority; the headers say who is calling, not what they may do, so the rules are yours to enforce.
A request without the role header did not come through the platform, for example your own `curl`.

`platform.whoami()` resolves with `{ role, email, sub }` for the same person, for showing "Signed in as …" in the page.
It works where `request` works and fails the same way elsewhere.
Never send it back to your server as proof of identity: read the headers instead.

### Limits

Text bodies only, no binary and no streaming.
At most 1 MiB each way.
Only `content-type` and the caller headers above pass through: the platform drops every other request and response header, so do not rely on cookies, auth headers or custom headers.

### Where it works

On the latest version, with the feature enabled: wherever the owner opens the page in the app, and on the page shared with named people.
In the app that is docked beside any chat, in the Artifacts library, and on the page that Open in new tab opens; unlike `sendPrompt` into the chat, it needs no chat with the publishing agent.
On a past version, the call rejects with `timeout` after 3 minutes.
The wait is that long because waking a hibernated agent can take up to 2 minutes.
Show a loading state while you wait.

### Build the page for a missing server

- On `app-not-listening`, show a clear state such as "Server is starting" or "Ask the agent to start the server", with a retry button.
  Do not show a blank page.
- Consider putting a snapshot of the current state in the HTML when you publish, so the page is still useful for reading when the server is down or the page is opened elsewhere.
- Show errors inside the page, not only in the console.

### No browser dialogs

The frame is sandboxed without modals.
`confirm()`, `alert()` and `prompt()` are blocked silently, and `confirm()` returns `false`, so a button guarded by it does nothing.
Confirm destructive actions inline instead, for example a button that asks "Click again to delete" on the first click.
