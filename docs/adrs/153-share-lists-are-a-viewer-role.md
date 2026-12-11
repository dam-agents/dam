---
id: 153
title: Share lists are a viewer role on what they share
status: accepted
supersedes:
subsystem: security-and-credentials
tags: [access, iam, roles, environments, artifacts, sharing]
summary: An Environment and an artifact become resources under their Agent, and a name on one of the three share lists is the viewer role on what that list shares, which opens it at its address or share link and nothing else of the Agent, though a live interactive page lets its viewer make the Agent act; an Agent of another owner on an Environment's list holds viewer there, the one role an Agent holds outside its account; nobody gains or loses access.
---

# ADR-153: Share lists are a viewer role on what they share

**Date:** 2026-12-10 **Status:** Accepted **Owner:** @jezekra1

**Amends:** ADR-141 — an Agent may hold one role outside its own account, `viewer`, on an Environment whose list names it.
The rest of ADR-141 stands.

## Context

After ADR-141 one decision answers who may do what, from roles held on a resource.
The Environment gate asks it for the owner and the Agent's editors.
Three share lists still decide on their own: an Environment's members, the members of all of an Agent's Environments, and a restricted artifact's viewers.
Each has a check of its own in the gate, the front door, the list of Environments shared with an Agent and the share host, so a rule changes in several places, and the access page cannot show the lists in the same model.

## Decision

A name on a share list is a binding of the role `viewer` on the one thing the list shares, as Google Cloud IAM binds a role on one resource.

- An Environment and an artifact are resources under their Agent; an artifact of the owner's own sits under the account.
  Each carries its lists: an Environment the people and Agents on its own list and on its Agent's list, an artifact its visibility and Viewer Allowlist.
- `viewer` is given from those lists alone, and only on an Environment or an artifact, never on an Agent or an account.
  So a list reaches nothing else of the Agent.
- `viewer` opens an Environment at its addresses, and an artifact at its share link.
  Each is a permission of its own, asked only by the gate or the share host, and by no API call.
- A viewer of an interactive page whose Agent is live uses the page as the owner does: it sends the Agent prompts and requests, and writes the page's data.
  So a name on that list is trusted with what the Agent holds, as an editor is; this was so before, and this decision changes no one's access.
- A private artifact's list names no viewer.
- The roles held on an Agent reach its Environments and artifacts, so an Agent that acts as its owner, which has no editors (ADR-152), has none on them either; its share lists still name viewers.
- An Agent of another owner on an Environment's list holds `viewer` on that Environment.
  It is the one role an Agent ever holds outside its own account.
- The gate keeps admitting the owner, the Agent's editors and the Agent itself by their roles; the Agent's parent is not admitted by its role.
  The share host keeps admitting the owner alone without a list; an editor or the Agent is not.
- An Agent at the gate is decided with its Agent Key, which is asked for opening Environments and nothing else.
  The scopes of the Agent's API keys play no part there, as before.
- The lists are edited where they are today, and the gate and the share host keep their own sign-ins.

Nobody gains or loses access: a test holds every site's new decision to a copy of its old one, in every situation it generates.
The one exception is an Environment whose Agent is gone, which now opens to nobody until it is deleted with its Agent.

## Consequences

- **Easier:** a rule about who opens an Environment or a shared artifact changes in one function; four sites asked their own checks before.
- **Easier:** the recorded table of every permission in every situation now shows the lists beside the other roles, so a reviewer reads one file.
- **Harder:** an Agent's own key now lists the permission that opens Environments, so the API key form shows one more row that no API call asks.
- **Harder:** `viewer` holds both reads on both kinds of resource, so the table shows an artifact viewer allowed to open Environments, on an artifact where nothing asks it.
- **Committed-to:** a share list only ever binds `viewer`, which opens the one thing the list shares; a list that reaches anything else of the Agent needs another decision.
- **Harder:** one role covers reading a restricted artifact and driving a live interactive page's Agent, so the decision cannot let a person read a page without letting them drive it.
- **Committed-to:** the account check in the decision has one exception, for `viewer`; any other cross-account role needs a new decision.

## Alternatives Considered

- **Keep the lists' own checks beside the decision** — four places decide, and the access page cannot show them.
- **Ask `environments:read` at the gate** — an Agent's parent holds it, and would open every Environment of its sub-agent.
- **Ask `artifacts:read` at the share host** — the Agent and its editors hold it, and would open every restricted artifact.
- **A role per list** — three roles for one relationship, each with the same one or two reads.
