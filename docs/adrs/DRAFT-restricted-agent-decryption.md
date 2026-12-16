---
title: A Restricted Agent's gateway decrypts every host with certificates made on demand
status: proposed
subsystem: restricted-agents
tags: [envoy, egress, certificates, restricted-agents]
summary: A Restricted Agent's gateway terminates TLS for any host, with a certificate the api-server signs per host name on demand, so a person can approve a request by its content.
---

# ADR-DRAFT: A Restricted Agent's gateway decrypts every host with certificates made on demand

**Date:** 2026-12-11 **Status:** Proposed **Owner:** @jjeliga

## Context

A Restricted Agent sends nothing outside its organization unless a person approves that one request, and the person has to see what the request carries.
The gateway decrypts only hosts a Connection names, because it holds a certificate only for those; for every other host it sees the server name and nothing else.
A certificate for a host cannot be made ahead of time, since the agent picks the host.

## Decision

The gateway of a Restricted Agent terminates TLS for every host, and gets the certificate for a host the first time the agent asks for it.
The api-server signs that certificate from an intermediate under the install's gateway CA.

- Only a Restricted Agent's gateway asks, and the api-server signs for no other.
- A Restricted Agent always has a gateway of its own, never one shared with its owner's other Agents.
- A certificate is for one plain host name; a name of the cluster's own is refused.
- One Agent gets certificates for a bounded number of names.
- The gateway relies on an Envoy extension that Envoy marks alpha.
  We replace this mechanism only when it stops working or proves a problem in use, not because of that label.

## Alternatives Considered

- **Certificate per host through cert-manager, then a gateway restart** — two approvals and a restart of the gateway per new host.
- **A second proxy in front of the gateway that decrypts** — a second place that holds keys and enforces rules, and a second hop for every request.
- **A wildcard or CA certificate inside the gateway** — a CA key in every gateway pod, next to the agent it constrains.
- **Approve by host name only** — the person cannot see what leaves, which is the point of the constraint.

## Consequences

- **Easier:** a request to a new host is decrypted with no restart; in the trial a new host took one extra round trip and later requests used the cached certificate.
- **Easier:** the check sees method, address, headers and body of every outside request, where today it sees a server name.
- **Harder:** an install now keeps a CA key in the api-server pod; it is short-lived and rotated, and a leaf lives two days.
- **Harder:** the agent chooses the names, so its gateway and the api-server keep state per name; the bound per Agent and the gateway's own limits cap it, and only that Agent's gateway is affected.
- **Harder:** a failed certificate fetch does not end the agent's handshake by itself; the gateway needs a handshake deadline, which the trial showed.
- **Harder:** software that pins a server's certificate fails through this gateway, as it does today for Connection hosts.
- **Committed-to:** an Envoy version that has the on-demand certificate extension.
- **Committed-to:** the sandbox trusts the gateway CA and the gateway presents leaf and intermediate; a client that ignores the presented intermediate cannot connect.
