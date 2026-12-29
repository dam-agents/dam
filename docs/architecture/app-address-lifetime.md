# App address lifetime

Last verified: 2026-12-28

An [App Address](apps.md#addresses-and-the-gate) can outlive the App it opened.
The api-server keeps enough information to explain that a known address is gone, without keeping the App's machine or private details.

## How it works

Deleting an App keeps its host and declared endpoint names in Postgres, in the same transaction that removes its live record.
These address records have no expiry, but a new App reusing a host removes its old deletion record.
The new App serves the address under its own access rules.
They do not appear in App lists or count as running Apps.
Deleting a parent, expiry cleanup and repeated cleanup all use the same deletion boundary.

A known deleted address answers with HTTP 410 and a page explaining that the App was deleted or expired.
An expired App answers that way even before cleanup deletes its machine.
The page asks the visitor to contact whoever sent the link for a new one.
It requires no sign-in and shows neither an owner nor a deletion time.

An unknown host or undeclared endpoint answers with HTTP 404.
An address deleted before the platform began keeping address records cannot be distinguished from an unknown address.
The explanation lasts while the install serves the same Apps domain and retains its database.

A loading page notices when its App disappears and reloads into the explanation rather than waiting forever.
API calls receive a plain failure response, and WebSocket connections are refused.
These responses cannot be cached.

## Startup failures

A visitor admitted to a live App gets an explanation of a known startup failure, such as insufficient memory, full storage or a compute budget refusal.
The page offers another attempt and directs the visitor to the person who sent the link for help.
Unknown failures get a generic explanation; raw controller messages and errors stay in the platform's logs.
A slow endpoint alone is not declared failed: the loading page keeps checking it.

## Addresses under `.localhost`

On a local install and in an install inside an App, App addresses are plain HTTP under `.localhost`, with a port.
Such a name means the machine that asks, so an Agent's tools and browser would look for the App on the Agent's own machine.
There the Agent's machine listens on that port of its loopback and hands each connection to its gateway, unchanged.
The gateway routes it to the App gate with the Agent's key, as it does any App address ([credential-gateway](credential-gateway.md#the-agent-key-chain)).
An App's own machine runs no such relay: it holds no key, and the software in it may need the port.

## Guarantees

- A deleted address keeps only its host and endpoint names, not an owner, access lists, ports or readiness paths.
- A live App takes precedence over a deletion record and uses its normal access checks.
- Reading a deleted or expired address never starts its machine.
- A startup explanation passes the live App's normal access checks.

## Related

- [Apps](apps.md): creation, sharing, sign-in and endpoint readiness.
- [Persistence](persistence.md): the database holding address records.
