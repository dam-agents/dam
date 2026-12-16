"""Fakes for the onboarder's unit tests: the internal Sentry API (an HTTP server on 127.0.0.1),
Sentry's stores in memory and its OPA at its HTTP boundary, the state store, the realm roles and the
rule catalogue, and the platform's MCP Connections as its API lists them."""

from __future__ import annotations

import json
import re
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx
from sentry.data_rules.written import WriteRefused
from sentry.store import MemoryDestinationStore, MemoryRuleStore

from platform_sentry.onboarder.data_rules import DataRules, Opa

TOKEN = "test-service-token-7f3a"
POLICY = "Agents may do what their description says they do, and nothing else."
WORKBENCH = (
    "Helps the team work on issues in the s-and-p-team demo repositories. It reads and summarizes issues, "
    "posts comments, and hands an issue back and forth between the developer and the tester with its "
    "labels, ready for testing or needs a fix. It never closes issues."
)
WORKBENCH_JOB = (
    "It reads and summarizes issues, posts comments, and hands an issue back and forth between the "
    "developer and the tester with its labels, ready for testing or needs a fix."
)

# What the stubbed PRB decides, by scope, as sentry's decision carries it: (effect, basis, limit).
# Everything else has no rule. issue_write.reopen is a deny the description does not state.
DECIDED = {
    "issue_read": ("allow", WORKBENCH_JOB, False),
    "add_issue_comment": ("allow", WORKBENCH_JOB, False),
    "issue_write.label": ("allow", WORKBENCH_JOB, False),
    "issue_write.close": ("deny", "It never closes issues.", True),
    "issue_write.reopen": ("deny", None, False),
}

# The tools a server lists, as the platform read them: name -> (readOnly, description). A tool with no
# description is listed without one, as from a server that gives none.
SERVER_TOOLS = {
    "issue_read": (True, "Get information about a specific issue in a GitHub repository."),
    "issue_write": (False, "Create a new or update an existing issue in a GitHub repository."),
    "add_issue_comment": (False, "Add a comment to a specific issue in a GitHub repository."),
    "search_issues": (True, "Search for issues in GitHub repositories."),
    "get_label": (True, "Get a specific label from a repository."),
    "list_tags": (True, None),
    "search_code": (True, "Search for code across GitHub repositories."),
    "merge_pull_request": (False, "Merge a pull request in a GitHub repository."),
    "delete_repository": (False, "Delete a GitHub repository."),
}
OPERATIONS = {"issue_write": ["close", "reopen", "assign", "label", "edit", "create"]}
EVERY = object()
# The api-server's bounds on one write of policy rules: items of one rule, and rules.
RULE_MAX_ITEMS = 100
RULES_MAX = 200


def _out_of_bounds(rules: list[dict]) -> bool:
    """A write the api-server refuses: a rule over its item limit, or too many rules."""
    return len(rules) > RULES_MAX or any(
        len(r.get(key) or []) > RULE_MAX_ITEMS for r in rules for key in ("operations", "agents", "roles")
    )


def _answer(handler: BaseHTTPRequestHandler, status: int, body) -> None:
    data = json.dumps(body).encode()
    handler.send_response(status)
    handler.send_header("content-type", "application/json")
    handler.send_header("content-length", str(len(data)))
    handler.end_headers()
    handler.wfile.write(data)


class _Served:
    def start(self, handler: type[BaseHTTPRequestHandler]) -> None:
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def stop(self) -> None:
        self.server.shutdown()
        self.server.server_close()

    def puts(self, path: str | None = None) -> list[dict]:
        return [r for r in self.requests if r["method"] == "PUT" and (path is None or r["path"] == path)]


class FakeApi(_Served):
    """the internal Sentry API: answers from ``agents`` and ``connections`` and records every request.
    ``agents`` are the Agent resources the install holds (``cr``); ``GET /internal/sentry/agents``
    answers them as the api-server does (``listed_agents``); ``ignores_include`` answers as an
    api-server older than the ``include=sentry-off`` flag. ``agents_status`` answers that GET with
    an error, ``agents_body`` with a body of its own."""

    def __init__(self) -> None:
        self.agents: list[dict] = []
        self.agents_status = 200
        self.agents_body: object = None
        self.ignores_include = False
        self.connections: dict[str, list[dict]] = {}
        self.requests: list[dict] = []
        self.get_status = 200
        # One Agent's Connections answered with an error, by Agent id.
        self.connections_status: dict[str, int] = {}
        self.put_status = 200
        self.policy = {"text": "", "version": 0, "rulesVersion": None, "rules": []}
        # Each Agent's policy, as the internal Sentry API answers it; an Agent not listed has
        # none saved yet (version 0). ``agent_policy_status`` answers an Agent's GET with an error.
        self.agent_policies: dict[str, dict] = {}
        self.agent_policy_status: dict[str, int] = {}
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def _record(self) -> dict:
                length = int(self.headers.get("content-length") or 0)
                body = json.loads(self.rfile.read(length)) if length else None
                req = {
                    "method": self.command,
                    "path": self.path,
                    "auth": self.headers.get("authorization"),
                    "body": body,
                }
                fake.requests.append(req)
                return req

            def _authorized(self) -> bool:
                if self.headers.get("authorization") != f"Bearer {TOKEN}":
                    _answer(self, 401, {"error": "unauthorized", "message": "a valid service token is required"})
                    return False
                return True

            def do_GET(self):  # noqa: N802
                self._record()
                if not self._authorized():
                    return
                path, _, query = self.path.partition("?")
                if path == "/internal/sentry/agents":
                    if fake.agents_status != 200:
                        return _answer(self, fake.agents_status, {"error": "internal", "message": "store down"})
                    if fake.agents_body is not None:
                        return _answer(self, 200, fake.agents_body)
                    return _answer(self, 200, {"agents": fake.listed_agents(query)})
                if self.path == "/internal/sentry/company-policy":
                    return _answer(self, 200, fake.policy)
                m = re.fullmatch(r"/internal/sentry/agents/([^/]+)/policy", self.path)
                if m:
                    status = fake.agent_policy_status.get(m[1], 200)
                    if status != 200:
                        return _answer(
                            self, status, {"error": "sentry-off" if status == 409 else "not-found", "message": "no"}
                        )
                    return _answer(self, 200, {"agentId": m[1], **fake.agent_policy(m[1])})
                m = re.fullmatch(r"/internal/sentry/agents/([^/]+)/tool-rules", self.path)
                status = fake.connections_status.get(m[1], fake.get_status) if m else fake.get_status
                if status != 200:
                    return _answer(self, status, {"error": "bad_request", "message": "agent id is malformed"})
                if not m:
                    return _answer(self, 404, {"error": "not_found", "message": "no such route"})
                _answer(self, 200, {"agentId": m[1], "connections": fake.connections.get(m[1], [])})

            def do_PUT(self):  # noqa: N802
                req = self._record()
                if not self._authorized():
                    return
                if self.path == "/internal/sentry/company-rules":
                    body = req["body"]
                    if any(r.get("kind") not in ("grant", "restrict") for r in body["rules"]):
                        return _answer(self, 400, {"error": "bad-request", "message": "a rule has no kind"})
                    if _out_of_bounds(body["rules"]):
                        return _answer(self, 400, {"error": "bad-request", "message": "too many items"})
                    if body["version"] != fake.policy["version"]:
                        return _answer(self, 409, {"error": "stale-version", "message": "the policy moved on"})
                    fake.policy = {
                        **fake.policy,
                        "rulesVersion": body["version"],
                        "rules": [
                            {**r, "agents": [{"id": a, "name": None} for a in r["agents"]]} for r in body["rules"]
                        ],
                    }
                    return _answer(self, 200, {"version": body["version"], "written": len(body["rules"])})
                m = re.fullmatch(r"/internal/sentry/agents/([^/]+)/policy-rules", self.path)
                if m:
                    body, held = req["body"], fake.agent_policy(m[1])
                    if any(
                        r.get("kind") not in ("grant", "restrict")
                        or not r.get("roles")
                        or "agents" in r
                        or "dg_rules" in r
                        for r in body["rules"]
                    ) or _out_of_bounds(body["rules"]):
                        return _answer(self, 400, {"error": "bad-request", "message": "a malformed rule"})
                    if body["version"] != held["version"]:
                        return _answer(self, 409, {"error": "stale-version", "message": "the policy moved on"})
                    fake.agent_policies[m[1]] = {**held, "rulesVersion": body["version"], "rules": body["rules"]}
                    return _answer(self, 200, {"version": body["version"], "written": len(body["rules"])})
                if fake.put_status != 200:
                    return _answer(self, fake.put_status, {"error": "invalid_rules", "message": "rule 3: bad mode"})
                m = re.fullmatch(r"/internal/sentry/agents/([^/]+)/connections/([^/]+)/tool-rules", self.path)
                for conn in fake.connections.get(m[1], []) if m else []:
                    if conn["connection"] == m[2]:
                        conn["rules"] = [r for r in conn.get("rules") or [] if r.get("origin") != "description"] + [
                            {**r, "origin": "description"} for r in req["body"]["rules"]
                        ]
                n = len(req["body"]["rules"])
                _answer(self, 200, {"written": n, "unchanged": 0, "removed": 0, "skipped": []})

            def log_message(self, *args):  # quiet
                pass

        self.start(Handler)

    def holding(self, *crs: dict) -> FakeApi:
        """The install holds these Agent resources, and no other."""
        self.agents = list(crs)
        return self

    def listed_agents(self, query: str = "") -> list[dict]:
        """The Agents as the api-server lists them. With ``include=sentry-off``, every Agent, the
        details only of those with Sentry on; without it, or from an api-server older than the
        flag (``ignores_include``), only the Agents with Sentry on. The older one sends no
        ``sentry`` key."""
        include_off = query == "include=sentry-off" and not self.ignores_include
        listed = []
        for a in self.agents:
            agent_id = a["metadata"]["name"]
            if a.get("spec", {}).get("sentry") is True:
                item = {
                    "id": agent_id,
                    "name": a["spec"].get("name") or agent_id,
                    "description": a["spec"].get("description") or "",
                }
                listed.append(item if self.ignores_include else {**item, "sentry": True})
            elif include_off:
                listed.append({"id": agent_id, "sentry": False})
        return listed

    def agent_requests(self) -> list[dict]:
        """The requests other than the list of Agents each loop starts with."""
        return [r for r in self.requests if r["path"].partition("?")[0] != "/internal/sentry/agents"]

    def agent_policy(self, agent_id: str) -> dict:
        return self.agent_policies.get(agent_id) or {"text": "", "version": 0, "rulesVersion": None, "rules": []}

    def agent_rule_puts(self, agent_id: str | None = None) -> list[dict]:
        return [
            r
            for r in self.puts()
            if r["path"].endswith("/policy-rules")
            and (agent_id is None or r["path"] == f"/internal/sentry/agents/{agent_id}/policy-rules")
        ]


class FakeOpa:
    """Sentry's OPA at its HTTP boundary, as the onboarder publishes to it: the policies it holds
    (``policies``, by id), every PUT it was sent (``puts``), and a ``refuse`` that answers a PUT
    with 400, as OPA answers a policy it cannot compile."""

    def __init__(self) -> None:
        self.policies: dict[str, str] = {}
        self.puts: list[str] = []
        self.refuse = False
        self.http = httpx.Client(base_url="http://opa.test", transport=httpx.MockTransport(self._handle))
        self.opa = Opa("http://opa.test", http=self.http)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        policy_id = request.url.path.removeprefix("/v1/policies/")
        if request.method == "PUT":
            self.puts.append(policy_id)
            if self.refuse:
                return httpx.Response(400, json={"code": "invalid_parameter", "message": "error(s) occurred"})
            self.policies[policy_id] = request.content.decode()
            return httpx.Response(200, json={})
        if request.method == "GET" and policy_id in self.policies:
            return httpx.Response(200, json={"result": {"id": policy_id, "raw": self.policies[policy_id]}})
        return httpx.Response(404, json={"code": "resource_not_found"})


class RuleStore(MemoryRuleStore):
    """Sentry's rule store in memory, with the writes it was asked for (``writes``, by scope), a
    ``refuse`` that refuses the next writes with those errors, ``down``, as a store whose database
    cannot be reached, and ``forget``, as one whose database was reset."""

    def __init__(self) -> None:
        super().__init__()
        self.writes: list[tuple[str, str, dict]] = []
        self.refuse: list[str] | None = None
        self.down = False

    def _load(self):
        if self.down:
            raise ConnectionError("the database is down")
        return super()._load()

    def replace(self, body, *, scope_kind, agent_name="", before_commit=None):
        if self.down:
            raise ConnectionError("the database is down")
        self.writes.append((scope_kind, agent_name, json.loads(json.dumps(body))))
        if self.refuse is not None:
            raise WriteRefused(list(self.refuse))
        return super().replace(body, scope_kind=scope_kind, agent_name=agent_name, before_commit=before_commit)

    def forget(self, agent_name: str | None = None) -> None:
        with self._lock:
            if agent_name is None:
                self._org = None
            else:
                self._agents = [a for a in self._agents if a.agent_name != agent_name]


class Stores:
    """Sentry's stores and its OPA, as the onboarder writes to them and the data check reads them:
    the rule store, the destination store and the OPA, and the ``DataRules`` the steps take."""

    def __init__(self) -> None:
        self.rules = RuleStore()
        self.destinations = MemoryDestinationStore()
        self.fake_opa = FakeOpa()
        self.data = DataRules(self.rules, self.fake_opa.opa)

    @property
    def organisation(self) -> dict | None:
        """The company policy's write the store holds, as it was written."""
        held = self.rules.stored("organisation")
        return None if held is None else held.stored_form()

    def agent(self, agent_id: str) -> dict | None:
        """One Agent's write the store holds, as it was written."""
        held = self.rules.stored("agent", agent_id)
        return None if held is None else held.stored_form()

    @property
    def agents(self) -> dict[str, dict]:
        """Every Agent's write the store holds, by Agent id."""
        with self.rules._lock:
            return {w.agent_name: w.stored_form() for w in self.rules._agents}

    def writes(self, agent_id: str | None = None) -> list[dict]:
        """The writes asked of the store for one scope: the organisation's, or an Agent's."""
        kind, name = ("organisation", "") if agent_id is None else ("agent", agent_id)
        return [body for k, n, body in self.rules.writes if (k, n) == (kind, name)]

    def of(self, source: str) -> list[dict]:
        """The destination entries of one source."""
        return [e.as_dict() for e in self.destinations.written_entries() if e.source == source]


class FakeState:
    """The state store, in memory."""

    def __init__(self) -> None:
        self.saved: list[dict] = []
        self.companies: list[dict] = []
        self.agent_policies: list[dict] = []

    def save_data(self, agents: dict) -> None:
        self.saved.append(json.loads(json.dumps(agents)))

    def save_company(self, company: dict) -> None:
        self.companies.append(json.loads(json.dumps(company)))

    def save_agent_policies(self, policies: dict) -> None:
        self.agent_policies.append(json.loads(json.dumps(policies)))

    def load_agent_policies(self) -> dict:
        return json.loads(json.dumps(self.agent_policies[-1])) if self.agent_policies else {}

    def load_data(self) -> dict:
        return json.loads(json.dumps(self.saved[-1])) if self.saved else {}

    def load_company(self) -> dict:
        return json.loads(json.dumps(self.companies[-1])) if self.companies else {}


class FakeRealmRoles:
    """A second realm-roles provider (sentry.idp.realm_roles.RealmRoles), not Keycloak."""

    def __init__(self, roles: list[str] | None = None) -> None:
        self.roles = ["developer", "tester"] if roles is None else roles
        self.calls = 0

    def role_names(self) -> list[str]:
        self.calls += 1
        return list(self.roles)


class FakeCatalogue:
    """A rule catalogue and rule vocabulary, as ``company.ShippedCatalogue`` gives them: the test's
    small vocabulary (``vocabulary.py``) and one catalogue rule."""

    def __init__(self, rules: dict | None = None, error: Exception | None = None) -> None:
        from tests.onboarder.vocabulary import DG_001, VOCABULARY

        self.rules = {"DG-001": DG_001} if rules is None else rules
        self.error = error
        self.vocabulary_error: Exception | None = None
        self._vocabulary = VOCABULARY

    def fetch(self) -> dict:
        if self.error is not None:
            raise self.error
        return self.rules

    def vocabulary(self):
        if self.vocabulary_error is not None:
            raise self.vocabulary_error
        return self._vocabulary


def closed_port() -> int:
    """A port on 127.0.0.1 nothing listens on: a call to it gets no answer."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def cr(agent_id: str, description: str = WORKBENCH, **spec) -> dict:
    return {"metadata": {"name": agent_id}, "spec": {"name": agent_id, "description": description, **spec}}


def mcp_tool(name: str) -> dict:
    read_only, description = SERVER_TOOLS.get(name, (name.endswith("_read"), f"What {name} does."))
    return {"name": name, "readOnly": read_only, **({"description": description} if description else {})}


def github(
    conn_id: str = "conn-1",
    host: str = "api.githubcopilot.com",
    tools=EVERY,
    name: str = "GitHub",
    operations: dict | None = None,
    template: str = "custom-mcp-none",
) -> dict:
    """One of the platform's MCP Connections as its internal Sentry API lists it; ``tools=None`` while the platform has
    not read the server's tools."""
    names = list(SERVER_TOOLS) if tools is EVERY else tools
    return {
        "connection": conn_id,
        "name": name,
        "template": template,
        "host": host,
        "tools": None if names is None else [mcp_tool(t) for t in names],
        "operations": json.loads(json.dumps(OPERATIONS if operations is None else operations)),
        "rules": [],
    }
