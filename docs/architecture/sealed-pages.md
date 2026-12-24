# Sealed pages

Last verified: 2026-12-24

An [artifact](artifact-library.md) runs in the browser of whoever opens it, outside every network rule of the platform.
A **Sealed Page** is an artifact shown under a policy that keeps what it shows and reads inside the page.
It loads only from the platform and three allowed library hosts, and it cannot send itself to another address.
An owner turns it on for their own artifacts with an internal feature.

## How it works

### What a sealed page may load

A Sealed Page loads scripts, styles and fonts only from three allowed library hosts.
These are the hosts the platform's own viewers load their libraries from.
It takes images and media only from inside the page, as addresses that carry their own bytes, or from page data.
On a share link it may also load images and data from the content host, which serves the page.

The browser blocks everything else.
That covers requests to other sites, outside images, outside frames and form posts.
It also covers the page sending itself to another address.
The rule holds for every kind of artifact the platform renders as a page: HTML, React, Markdown and code, interactive or not.

A [Page Conversation](page-conversations.md) relies on this: it opens only on a Sealed Page, because the page reads what the Agent writes.
An unsealed page could send that to any server.
A page shown before the feature was on chats only once it is shown again.

### Who decides

The internal `sealed-artifacts` [feature](features.md) decides, read from the artifact's owner.
The person who opens the artifact never decides, because a visitor of a share link may have no account.
With the feature off, nothing changes.

The policy is applied when a page is shown, not when it is published.
So it holds for every version, old and new, and turning the feature off takes it away again.

### Why the policy comes from outside the page

A policy written inside the page stops its requests, but not the page sending itself to another address.
A policy on the document around the page stops both, a form post included.
So the platform always puts the policy outside the artifact's own code.

- **On a share link**, the content host sends the policy with the page.
  The share page around it lets its frame show only the content host, so the frame cannot be sent elsewhere.
- **In the app**, the artifact has no response of its own to carry a policy.
  A small platform frame, the **shell**, carries the policy and holds the artifact in a frame inside it.
  The artifact inherits the policy before its first line runs.
  The shell passes messages between the app and the artifact, so the [bridge](interactive-pages.md#the-bridge) works as before.

This was checked in Chromium, Firefox and WebKit.

### The blocked notice

A Sealed Page reports when the browser blocked something it tried to load or do.
The app then shows the owner one line above the page.
It says that content was blocked because it loads from another site, and to ask the Agent to fix it.
For an upload, or when the Agent is gone, it says to edit the source or upload a fixed file.
A share link shows its viewer one line in the bar above the page.

Page code can fake or hide the report, so the report decides only whether the line shows.
It carries no address, and nothing is stored.
The platform does not read pages to find what they load from outside.

### Fixing a page

Migration is the Agent's work.
The owner asks the Agent in a chat to fix one artifact, or all of the Agent's artifacts.
The Agent's artifact skill says how.
It puts images and outside data into the page or into page data, moves libraries to an allowed host, and turns frames into links.
Each fix is a new version, so the share link stays the same.
There is no button and no stored list of affected artifacts.

When an interactive page loads a script from a host other than the allowed ones, the publish check warns the Agent ([interactive-pages](interactive-pages.md#the-publish-check)).

### Rollout

Today the feature is internal and off by default, so each owner turns it on for themselves.
A Restricted Agent's artifacts are never Sealed Pages: they are static, by a stricter rule that follows the mark alone ([restricted-agent-content](restricted-agent-content.md#artifacts)).

## Guarantees

- A Sealed Page reaches no server but the platform and the allowed library hosts.
- A Sealed Page cannot send itself to another address.
- Whether an artifact is a Sealed Page follows its owner's feature, never the viewer's.
- The policy comes from outside the artifact's own code, on a share link and in the app.
- The blocked report decides nothing but whether the notice shows, and the platform stores none of it.

## Known limits

- A new tab still opens another site: from a link that a person clicks, or from the page's own script after any click on the page.
  On a page that holds a [Page Conversation](page-conversations.md), such a tab can carry what the Agent wrote and the titles of its steps.
- A blocked form post can open an empty tab that shows the address it was meant for.
  Nothing is sent to that address.
- A page that tries to send itself to another address reaches nothing, but the browser empties its frame.
  Opening the artifact again shows it.
- A Sealed Page trusts the allowed library hosts.
  One of them lists its builds in progress in public, with the address each was asked for, so a page can write data into such an address.
- In the app an image artifact is shown as a plain picture, not through the shell.
  A picture cannot run code or load anything else.
- An Agent cannot read a piece of page data back, so when it fixes a page it cannot find an outside address inside a piece.
- An Agent on its own image, or with an edited copy of its artifact skill, does not get the guidance to write or fix a Sealed Page.
- The feature is internal and off by default, so most artifacts are not sealed yet.

## Related

- [artifact-library](artifact-library.md): artifacts, the share host and the content host.
- [interactive-pages](interactive-pages.md): the bridge, page data and the publish check.
- [page-conversations](page-conversations.md): the owner's chat in a page, which needs a Sealed Page.
- [features](features.md): internal features and who reads them.
- [security-and-credentials](security-and-credentials.md): the trust boundaries a Sealed Page closes for artifacts.
