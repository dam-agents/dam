"""The destination catalogue, filled from the platform's Connections.

The catalogue says what each host a call goes to is: its types, its category and its trust. Each
loop, the onboarder writes one entry for each host the MCP Connections of the agents with Sentry on
call, as the internal Sentry API lists them (``GET /internal/sentry/agents/{id}/tool-rules``: each
Connection's ``host`` and ``template``), to Sentry's destination store
(``sentry.store.DestinationStore``, Postgres in an install) as one source, ``platform``. That write
replaces every entry of the source, so a host no Connection calls any more (a Connection deleted,
or its grant revoked) loses its entry in the same write. Only the Connections of agents with Sentry
on matter: they are the only calls the data check is asked about. The data check reads the
catalogue from the same store (``sentry.store.CachedCatalogue``).

Each entry:

- **type**: from the Connection's Template, by its id (``DestinationTypes.templates``: a GitHub
  Template gives ``github``). A custom MCP server Template names no service, so its type comes
  from the server's own host when that host is, or is under, a known service's domain
  (``DestinationTypes.hosts``: GitHub's MCP server domain gives ``github``). Otherwise none.
  Both tables are configuration (``SENTRY_DESTINATION_TYPES``, set by the chart), never code: the
  onboarder names no host and no Template of its own. The types always end in ``unknown`` too
  (``["github", "unknown"]``), as the store keeps every written entry: a rule for ``unknown``
  destinations still catches a host a Connection names. The sync writes them so, and so finds
  the store's entries equal to its own.
- **category**: ``external``. A host inside the cluster gets no entry: a written entry never makes
  a destination internal, and an in-cluster host keeps what the operator's catalogue says of it.
- **trust**: ``UNTRUSTED_EXTERNAL``, always: a written entry never trusts a destination.

An operator's entry wins over a written one, and the sync never writes, changes or removes one: it
writes only its own source. The write is made only when the store does not hold it, and only once
every agent with Sentry on has had its Connections read, so that an agent the API could not list
after a restart does not drop its hosts.
"""

from __future__ import annotations

import ipaddress
import json
from dataclasses import dataclass, field

from sentry.store import DestinationStore

from .log import log

SOURCE = "platform"
CATEGORY = "external"
TRUST_LEVEL = "UNTRUSTED_EXTERNAL"
NO_TYPE = "unknown"

# The DNS suffixes of a host inside the cluster.
CLUSTER_SUFFIXES = (".svc", ".svc.cluster.local", ".cluster.local", ".local", ".internal")


def in_cluster(host: str) -> bool:
    """A host inside the cluster: a single label (a Service's short name), a cluster DNS name, or a
    private, loopback or link-local address."""
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return "." not in host or host.endswith(CLUSTER_SUFFIXES)
    return address.is_private or address.is_loopback or address.is_link_local


@dataclass(frozen=True)
class DestinationTypes:
    """What type a Connection's host is: by its Template's id (``templates``), else by the domain
    the host is or is under (``hosts``, the longest domain first). Read from
    ``SENTRY_DESTINATION_TYPES``, ``{"templates": {id: type}, "hosts": {domain: type}}``."""

    templates: dict[str, str] = field(default_factory=dict)
    hosts: dict[str, str] = field(default_factory=dict)

    @classmethod
    def parse(cls, raw: str) -> DestinationTypes:
        """The tables of a JSON object; empty for an empty text. Raises ``ValueError`` when it is not
        ``{"templates": {str: str}, "hosts": {str: str}}`` (either part may be left out)."""
        if not raw.strip():
            return cls()
        doc = json.loads(raw)
        if not isinstance(doc, dict) or set(doc) - {"templates", "hosts"}:
            raise ValueError('expected {"templates": {...}, "hosts": {...}}')
        tables = []
        for part in ("templates", "hosts"):
            table = doc.get(part) or {}
            if not isinstance(table, dict) or not all(
                isinstance(k, str) and isinstance(v, str) and k and v for k, v in table.items()
            ):
                raise ValueError(f"{part} maps names to destination types")
            tables.append({k.strip().lower().rstrip("."): v.strip() for k, v in table.items()})
        return cls(*tables)

    def type_of(self, template: str | None, host: str) -> str:
        """The destination type of a Connection's host; ``unknown`` when neither table says."""
        found = self.templates.get((template or "").lower())
        if found:
            return found
        for domain in sorted(self.hosts, key=len, reverse=True):
            if host == domain or host.endswith("." + domain):
                return self.hosts[domain]
        return NO_TYPE


def entries(connections: list[dict], types: DestinationTypes | None = None) -> list[dict]:
    """One entry for each host outside the cluster the Connections call, sorted by host. Two
    Connections on one host give one entry, with the types either gives, then ``unknown``."""
    types = types or DestinationTypes()
    by_host: dict[str, set[str]] = {}
    for conn in connections:
        host = (conn.get("host") or "").strip().lower().rstrip(".")
        if not host or in_cluster(host):
            continue
        by_host.setdefault(host, set()).add(types.type_of(conn.get("template"), host))
    out = []
    for host, kinds in sorted(by_host.items()):
        known = sorted(kinds - {NO_TYPE})
        out.append(
            {
                "host_pattern": host,
                "data_destination_types": [*known, NO_TYPE],
                "data_destination_category": CATEGORY,
                "data_destination_trust_level": TRUST_LEVEL,
            }
        )
    return out


def _comparable(found: list[dict]) -> list[str]:
    keys = ("host_pattern", "data_destination_types", "data_destination_category", "data_destination_trust_level")
    return sorted(json.dumps({k: e.get(k) for k in keys}, sort_keys=True) for e in found)


def sync(store: DestinationStore, enforcing: dict, seen: dict, types: DestinationTypes | None = None) -> bool:
    """Write the catalogue entries of the agents' Connections to the store unless it holds them.
    Returns whether it wrote. Waits while an agent with Sentry on has not had its Connections read.
    Raises when the store cannot be reached or refuses the write (``destinations-unavailable``,
    next loop)."""
    if any(agent_id not in seen for agent_id in enforcing):
        return False
    wanted = entries([c for agent_id in sorted(enforcing) for c in seen.get(agent_id) or []], types)
    held = [e.as_dict() for e in store.written_entries() if e.source == SOURCE]
    if _comparable(held) == _comparable(wanted):
        return False
    store.replace_written(SOURCE, wanted)
    log(
        "destinations-written",
        source=SOURCE,
        hosts=[e["host_pattern"] for e in wanted],
        removed=sorted({e.get("host_pattern") for e in held} - {e["host_pattern"] for e in wanted}),
    )
    return True
