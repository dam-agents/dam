"""The onboarder's loop: onboarding, then OPA, then the destinations, then the company step, then the
agent policy step, every poll period.

Each loop lists the Agents through the internal Sentry API (``clients.SentryAgents``,
from whichever Agent store ``agentStore.authority`` puts in charge), onboards each agent with Sentry
on whose fingerprint changed (``onboarding.step``), makes sure Sentry's OPA serves the data rules
the store holds (``data_rules.keep_published``), then keeps the destination catalogue current with
the hosts of the Connections those agents hold (``destinations.sync``), then the company policy's
rules (``company.company_step``) against those Connections, then each of those agents' own policy's
rules (``agent_policy.agent_policy_step``). A failure of OPA, of the destinations or of the company
step is logged (``data-rules-unpublished``, ``destinations-unavailable``,
``company-policy-unavailable``) and stops none of the other steps. The company step waits, logged
with the Agents it waits for (``company-policy-waiting``), until the Connections of every agent with
Sentry on were read once since the start: split on part of them, its rules on the rest would match
nothing and be removed; the agent policy step isolates
each agent's failure (``agent-policy-failed``); any other failure is logged (``loop-error``) and the
next loop tries again. The realm roles are read at most once a loop, shared by both steps. Each
loop's outcome goes to ``Health``.

At start (``Service.from_settings``) the store's schema is brought up to date
(``sentry.store.postgres.migrate``), so the data check and the onboarder find the same tables.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field

from sentry.idp import RealmRoles
from sentry.store import DestinationStore

from . import agent_policy, company, data_rules, destinations, onboarding
from .clients import SentryAgents, SentryApi
from .company import ShippedCatalogue
from .health import Health
from .log import log
from .org_policy import organisation_policy
from .settings import Settings
from .state import Agents, ConfigMapState, Kube, StateStore


class LoopRoles:
    """The realm roles, read at most once a loop: the first ``role_names()`` asks the provider, the
    rest of the loop gets its answer (or its failure) again."""

    def __init__(self, roles: RealmRoles) -> None:
        self.roles = roles
        self._answer: list[str] | None = None
        self._error: Exception | None = None

    def role_names(self) -> list[str]:
        if self._error is not None:
            raise self._error
        if self._answer is None:
            try:
                self._answer = list(self.roles.role_names())
            except Exception as err:
                self._error = err
                raise
        return list(self._answer)


@dataclass
class Service:
    """The onboarder's collaborators and its in-memory state."""

    settings: Settings
    listing: Agents
    store: StateStore
    api: SentryApi
    data: data_rules.DataRules
    destinations: DestinationStore
    roles: RealmRoles
    catalogue: ShippedCatalogue
    health: Health
    agents: dict = field(default_factory=dict)
    company: dict = field(default_factory=dict)
    agent_policies: dict = field(default_factory=dict)
    seen: dict = field(default_factory=dict)
    decide_fn: onboarding.DecideFn = onboarding.decide

    @classmethod
    def from_settings(cls, settings: Settings) -> Service:
        from sentry.store.postgres import PostgresDestinationStore, PostgresRuleStore, create_pool, migrate

        dsn = settings.database_url.value()
        migrate(dsn)
        pool = create_pool(dsn)
        store = ConfigMapState(Kube(), settings.state_namespace, settings.state_configmap)
        api = SentryApi(settings.api_url, settings.service_token)
        return cls(
            settings=settings,
            listing=SentryAgents(api),
            store=store,
            api=api,
            data=data_rules.DataRules(PostgresRuleStore(pool), data_rules.Opa(settings.opa_url)),
            destinations=PostgresDestinationStore(pool),
            roles=settings.realm_roles(),
            catalogue=ShippedCatalogue(),
            health=Health(settings.unreachable_loops),
            decide_fn=lambda agent, connection, policy: onboarding.decide(agent, connection, policy, llm=settings.llm),
        )

    def load(self) -> None:
        """The state the last run left in the ConfigMap."""
        self.agents = self.store.load_data()
        self.company = self.store.load_company()
        self.agent_policies = self.store.load_agent_policies()

    def policy(self) -> str:
        """The organisation policy the Rules Builder is given, read on each loop."""
        return organisation_policy(self.settings.org_policy, self.settings.org_policy_file)

    def run_once(self) -> bool:
        """One loop. Returns whether it succeeded: the API listed the Agents and
        answered at least one call with a 2xx. A list it did not answer, or answered malformed, fails
        the loop (``loop-error``) before any agent is dropped. The API counts as unreachable for the
        loop when a call to it got no answer and none got one. Records the outcome in ``health``."""
        self.api.reset_counts()
        listed = False
        llm = self.settings.llm
        try:
            enforcing = onboarding.step(
                self.listing,
                self.store,
                self.api,
                self.agents,
                self.policy(),
                decide_fn=self.decide_fn,
                seen=self.seen,
                retry_seconds=self.settings.retry_seconds,
            )
            listed = True
            roles = LoopRoles(self.roles)
            try:
                data_rules.keep_published(self.data.store, self.data.opa)
            except Exception as err:  # noqa: BLE001 - the store or OPA down: tried again next loop
                # OPA's own answer (a compile error, say) is the PublishFailed's detail, not its text.
                opa_said = getattr(err, "detail", None)
                log(
                    "data-rules-unpublished",
                    error=type(err).__name__,
                    detail=str(err)[:300],
                    **({"opa_detail": opa_said[:300]} if isinstance(opa_said, str) and opa_said else {}),
                )
            try:
                destinations.sync(
                    self.destinations,
                    enforcing,
                    self.seen,
                    destinations.DestinationTypes.parse(self.settings.destination_types),
                )
            except Exception as err:  # noqa: BLE001 - the store unreachable or refusing: retried next loop
                log("destinations-unavailable", error=type(err).__name__, detail=str(err)[:300])
            unread = sorted(set(enforcing) - set(self.seen))
            if unread:
                log("company-policy-waiting", agents=unread, reason="their Connections could not be read")
            else:
                try:
                    connections = [c for agent_id in sorted(self.seen) for c in self.seen[agent_id]]
                    self.company = company.company_step(
                        self.store,
                        roles,
                        self.catalogue,
                        self.company,
                        connections,
                        enforcing,
                        self.api,
                        self.data,
                        retry_seconds=self.settings.retry_seconds,
                        llm=llm,
                    )
                except Exception as err:  # noqa: BLE001 - the API, the IdP or the store: retried next loop
                    log("company-policy-unavailable", error=type(err).__name__, detail=str(err)[:300])
            try:
                agent_policy.agent_policy_step(
                    self.store,
                    roles,
                    self.catalogue,
                    self.agent_policies,
                    enforcing,
                    self.seen,
                    self.api,
                    self.data,
                    retry_seconds=self.settings.retry_seconds,
                    llm=llm,
                )
            except Exception as err:  # noqa: BLE001 - the state store: retried next loop
                log("agent-policies-unavailable", error=type(err).__name__, detail=str(err)[:300])
        except Exception as err:  # noqa: BLE001 - keep watching; the next loop retries
            log("loop-error", error=type(err).__name__, detail=str(err)[:300])
        unreachable = self.api.unreachable > 0 and self.api.answered == 0
        succeeded = listed and self.api.succeeded > 0
        self.health.record(succeeded=succeeded, dam_unreachable=unreachable)
        return succeeded

    def run_forever(self) -> None:
        while True:
            self.run_once()
            time.sleep(self.settings.poll_seconds)
