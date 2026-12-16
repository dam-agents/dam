"""Sentry's onboarder: Sentry inside the platform, as a service.

It lists the Agents with Sentry on (``spec.sentry: true``) through the platform's internal Sentry
API, which reads them from whichever Agent store ``agentStore.authority`` puts in charge. For every
such agent it decides each tool of each of the agent's MCP Connections (each operation,
for a tool the platform decides per operation) from the agent's own description, with sentry's
Policy Rules Builder, and writes the decisions to the platform as that Connection's tool rules
(``onboarding``). It splits the company security policy an Operator writes, and each Agent's own
policy, into role rules, which go to the platform through its internal Sentry API, and data rules,
which go to Sentry's rule store and its OPA (``company``, ``agent_policy``, ``data_rules``); and it
fills the destination catalogue in Sentry's destination store from the hosts of those Connections
(``destinations``). The data check (``platform_sentry.data_check``) decides each call's data from
the same stores. It keeps its own state in a ConfigMap (``state``).

- Run: ``python -m platform_sentry.onboarder``.
- Settings: ``settings.Settings``, every env name with its meaning and default.
- Health: ``GET /healthz`` and ``GET /readyz`` on ``SENTRY_HEALTH_PORT`` (``health``).
- Logs: one JSON object per line on stdout, ``{"event": ..., ...}``.
- Dev tool: ``python -m platform_sentry.onboarder decide --agent-json ... --connection-json ...``
  decides one agent on one Connection, with no cluster and no API.
"""
