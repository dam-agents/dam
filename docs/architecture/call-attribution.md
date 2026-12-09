# Call attribution

Last verified: 2026-12-15

A tool call is decided for the people the Agent acts for, so a policy rule can depend on the person who asked.
They are the people of the Session that made the call, not of every open turn of the Agent.
A Connection's call names its Session by a **Session token** that the api-server signs.

## How it works

### The people of a Session

The policy's input names the people the Agent acts for.
They come from the chat relay's record of open turns, kept per Session, which the gate reads in the same process ([agent-editors](agent-editors.md#who-did-what)).
They are the Sender of each running prompt of that Session, and anyone who steered it.
A prompt the relay stamps opens a turn for its Sender.
A steer, queue edit or rewrite adds its Sender to the open turns of its Session, and the prompt's response closes the turn.
A turn whose end the relay never sees expires after 15 minutes.
The record is kept per api-server replica, in memory.
Each person is their Keycloak username and the realm roles in the token they signed in with, which the api-server verified when the relay socket opened.
A sign-in with an API key carries no realm roles.

### The Session token

The runtime gives each Session an opaque **Session reference**.
A Connection's call names its Session by the Session token, in the header `x-platform-session-token`, never by the plain reference.
The token is a JWT signed with HMAC-SHA256 that names the Agent, the Session reference and when it was issued.
The api-server signs it with a key only it holds, the install Secret `<release>-apiserver-session-tokens`, which the chart generates and keeps across upgrades.
The runtime asks for a Session's token on the Agent's own harness route (`sessionTokens.v1.issue`).
The mesh admits that route only from that Agent's gateway, and the api-server signs the token for the Agent the route names.
A harness reads an entry's headers once for the life of a Session, so the token is per Session, not per turn, and has no expiry.
The runtime waits for it before it sends the Session's `session/new`, `session/load` or `session/resume`.
Frames to the harness after that one wait behind it, in order.
When the api-server gives none within five seconds, the Session starts without one.

### Where the token goes

A Connection's entry carries the token only when the gateway reads its requests.
That is an entry with an `https` address on a host the Connection injects its credential into, once the Connection has that credential.
Only such a host has a chain at the gateway, and only a chain can remove a header.
The api-server marks those entries when it delivers them to the runtime, and the runtime gives the token to a marked entry only.
Any other entry carries no token, so its calls act for nobody.
That is the entry of a Connection with no credential, of an OAuth Connection nobody has signed in to yet, or of one with a plain `http` address.
Its requests pass the gateway unread, as a TLS tunnel or as plain HTTP, so a token on them would reach the server the Connection names.
No rule of the company or an agent policy decides such a call.
The calls of a Connection with no credential pass whatever a restrict says; those of the other two are all refused once the Agent has Sentry on.
The platform's own entry carries the plain reference, which the platform's own MCP server reads for its tools.
A harness that takes MCP servers in its `session/new`, `session/load` and `session/resume` gets every entry there with its header.
A harness whose entries name variables, as Pi's do, gets the reference on the platform's entry of its file.
It gets the token on every marked entry, filled in per Session.
Bob lets its own file outrank a Session's entries, so its chat process hides from the file every entry the runtime wrote, as it hides the platform's own.
The gateway's check hands the token to the gate.
The Connection's chain removes it, and the reference, before the call goes upstream, so the server the Connection names never sees either.
A request of a [Restricted Agent](restricted-agents.md) that waits for its owner with its content shows neither.
Both are left out of what the owner reads, of what is stored and of the request's digest.

### Checking the token

The gate checks the token's signature and that its Agent is the calling Agent.
It then asks the Agent's runtime which Session its reference names (`sessions.byRef`), at every call, since a rewind gives the reference to a new Session.
Some calls act for nobody, and give people null, even while someone's turn is open in another Session:

- a call with no token, as every call of a Connection whose entry carries none;
- a call with a malformed, altered or wrongly signed token, or one signed for another Agent;
- a call whose reference the runtime does not know or cannot answer for;
- a scheduled run's call, or a channel turn's without a signed-in Sender.

The gate never reads a plain reference for a Connection's call, so a reference a call claims decides nothing.

### Limits

The token keeps a call from naming a Session it was not given.
Nobody can guess one, alter its reference to another Session's or its Agent to another Agent, or make one without the api-server's key.
It does not separate the Sessions of one Agent from each other.
They share the Agent's machine, so a process there can read the tokens of all its Sessions.
It can also ask the Agent's harness route for the token of any reference it knows.
So this attributes calls correctly for an Agent that behaves, and it is not a boundary between Sessions of one Agent.
The rules of the company security policy and of the agent policy read the people.

## Guarantees

- The people the Agent acts for are the Senders the relay stamped and the realm roles of their verified sign-in, never a Sender the client claims.
- A Connection's tool call is decided for the people of a Session only when it carries a Session token the api-server signed for the calling Agent.
  Any other call acts for nobody.
- The runtime puts the Session token only on an entry whose requests go through a chain that removes it, so it never reaches the server a Connection names.

## Related

- [agent-editors](agent-editors.md): the relay's record of who did what in each Session.
- [policy-decisions](policy-decisions.md): the rules that read the people's roles.
- [tool-access](tool-access.md): the tool rules and the gate that decides a call.
