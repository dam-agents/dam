"""Sentry's data check: what the egress gate asks about the data a tool call carries.

The platform decides who may make which tool call itself, in its own policy. For an agent with
Sentry on, once that policy allows a call, or before it asks someone to approve it, the gate asks
this service about the call's data. The service decides it in-process with ``sentry.decide``: it
classifies the call's arguments (the NER model, ``sentry.classification.model``), builds the
request flow (the destination from the destination catalogue, the agent, the people the call is
made for, each with their roles), asks Sentry's OPA, and maps the fired rules to their
sentences. The data rules and the destination entries are the onboarder's: it writes them to
Sentry's stores (Postgres) and publishes the composed policy to OPA. This service decides by the
policy OPA serves, whose answer states the fired rules' sentences, and reads the destination
catalogue from the same stores (``sentry.store.CachedCatalogue``).

- ``POST /v1/data-check`` (bearer ``SENTRY_DATA_CHECK_TOKEN``, which the gate presents), with
  ``{agent: {id, name}, connection: {id, name}, host, tool, operations, people, arguments}``.
  Answers 200 with ``{"verdict": "allow"}``, ``{"verdict": "deny", "policy": [sentence, ...],
  "carries": "<what data, in plain words>"}`` or ``{"verdict": "undecided", "reason": ...}``.
- ``GET /healthz``: the service is up.

Fails closed: a call ``decide()`` cannot decide (OPA unreachable, the classifier failing, the
catalogue unreadable, arguments too large to classify or not well-formed Unicode) is undecided, and
so is a refusal that quotes no sentence of a policy (the shipped rules, before the onboarder first
wrote the company policy's).

- Run: ``python -m platform_sentry.data_check``.
- Settings: ``settings.Settings``.
"""
