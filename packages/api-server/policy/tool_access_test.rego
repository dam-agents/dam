# The gate tests drive this policy for the rules a request can show:
# src/__tests__/unit/ext-authz-tool-access.test.ts, ext-authz-channel-limit.test.ts
# and restricted-connections.test.ts. Here is what those do not reach.
package platform.tool_access_test

import rego.v1

import data.platform.tool_access.decision

# A grant on mcp.example.com that reads notes only, with these fields merged into it.
grant(id, fields) := object.union(
	{
		"connection": {"id": id, "name": id, "templateId": "t", "toolAccess": null},
		"toolAccess": null,
		"channels": null,
		"template": {"defaultToolMode": "read-only", "toolAccess": {"readTools": ["notes_read"]}},
		"hosts": {"server": "mcp.example.com", "mcp": "mcp.example.com", "template": null, "injects": []},
	},
	fields,
)

access(read, write, overrides) := {"read": read, "write": write, "overrides": overrides}

notes := grant("notes", {})

asking := grant("a", {"toolAccess": access("allow", "ask", {})})

open := grant("o", {"toolAccess": access("allow", "allow", {})})

call(tool) := {"tool": tool, "arguments": {}}

# A POST to mcp.example.com, whose body is not read yet, with these fields merged into it.
question(grants, request) := {
	"agent": {"restricted": false, "grants": grants},
	"request": object.union(
		{"host": "mcp.example.com", "tlsHost": "mcp.example.com", "tls": true, "method": "POST", "connection": null},
		request,
	),
}

decide(grants, request) := d if d := decision with input as question(grants, request)

ask(grants, calls) := decide(grants, {"body": {"kind": "mcp", "batch": false, "calls": calls, "methods": ["tools/list"]}})

test_a_grant_the_policy_cannot_read_gives_no_decision if {
	elsewhere := grant("w", {"hosts": {"server": "elsewhere.example.com"}})
	ask([elsewhere], [call("notes_read")]).outcome == "pass"
	every fields in [
		{"connection": {"templateId": 7}},
		{"connection": {"toolAccess": {"mode": "unknown", "tools": null}}},
		{"connection": {"toolAccess": {"mode": "read-only", "tools": {}}}},
		{"connection": {"toolAccess": {"mode": "read-only", "tools": [{"name": 7, "readOnly": true}]}}},
		{"connection": {"toolAccess": {"mode": "read-only", "tools": [{"name": "w", "readOnly": "false"}]}}},
		{"toolAccess": access("allow", "deny", {})},
		{"toolAccess": access("allow", "channel-block", {})},
		{"toolAccess": "x"},
		{"toolAccess": access("allow", "allow", [])},
		{"channels": "C1"},
		{"channels": [7]},
		{"hosts": {"server": 7}},
		{"hosts": {"mcp": 7}},
		{"hosts": {"template": 7}},
		{"hosts": {"injects": [7]}},
		{"template": {"defaultToolMode": "unknown"}},
		{"template": {"toolAccess": {"readTools": "notes_read"}}},
		{"template": {"toolAccess": {"readTools": [7]}}},
		{"template": {"toolAccess": {"channelReads": []}}},
		{"template": {"toolAccess": {"channelReads": {"notes_read": 7}}}},
	] {
		not ask([object.union(elsewhere, fields)], [call("notes_read")])
	}
	every path in ["hosts", "hosts/mcp", "channels", "connection/name"] {
		not ask([json.remove(elsewhere, [path])], [call("notes_read")])
	}
}

test_a_body_the_policy_cannot_read_gives_no_decision if {
	body := {"kind": "mcp", "batch": false, "calls": [], "methods": []}
	decide([notes], {"body": body}).outcome == "pass"
	not decide([notes], {"body": {}})
	not decide([notes], {"body": {"kind": 7}})
	every field in ["calls", "methods"] {
		not decide([notes], {"body": object.remove(body, [field])})
		not decide([notes], {"body": object.union(body, {field: {}})})
	}
	every unreadable in [
		{"tool": "notes_read", "arguments": []},
		{"tool": "notes_read"},
		{"tool": 7, "arguments": {}},
		{"arguments": {}},
	] {
		not ask([notes], [call("notes_read"), unreadable])
	}
}

test_of_two_equally_strict_grants_the_first_gives_the_rule if {
	tied := object.union(asking, {"connection": {"id": "c"}})
	ask([asking, tied], [call("w")]).connection == "a"
	ask([tied, asking], [call("w")]).connection == "c"
}

test_an_allowed_call_names_a_grant_that_blocks_before_one_that_asks if {
	blocking := grant("b", {"toolAccess": access("allow", "block", {})})
	ask([asking, blocking], [call("notes_read")]) == {"outcome": "pass", "connections": ["b"]}
}

test_a_request_without_calls_names_no_connection_and_a_hold_names_its_call if {
	ask([notes], []) == {"outcome": "pass", "connections": []}
	ask([asking], [call("notes_read"), call("w")]).call == 1
}

test_a_call_that_names_no_tool_is_refused_unless_another_is_blocked if {
	unnamed := {"tool": null, "arguments": {}}
	ask([asking], [call("w"), unnamed]).refusal == "unnamed"
	ask([notes], [unnamed, call("notes_write")]).refusal == "blocked"
}

test_a_channel_limit_holds_on_a_grant_that_allows_every_tool if {
	limited := object.union(open, {"channels": ["C1"]})
	ask([limited], [call("notes_read")]).refusal == "channel-call"
}

test_a_blocked_call_is_refused_for_the_grant_that_blocks_it if {
	limited := object.union(open, {
		"channels": ["C1"],
		"template": {"toolAccess": {"channelReads": {"notes_read": "channel"}}},
	})
	strict := object.union(limited, {"connection": {"id": "s"}, "toolAccess": {"write": "block"}})
	picked := {"tool": "notes_read", "arguments": {"channel": "C1"}}
	refusal := ask([limited, strict], [picked, call("w")])
	[refusal.refusal, refusal.connection, refusal.refused] == ["channel-call", "o", [1]]

	# Of a channel limit and a plain block, the first grant's counts.
	ask([limited, notes], [call("w")]).refusal == "channel-call"
	ask([notes, limited], [call("w")]).refusal == "blocked"
}

test_a_batch_that_asks_is_refused_for_the_grant_that_asks if {
	blocking := grant("b", {"toolAccess": access("allow", "allow", {"other": "block"})})
	body := {"kind": "mcp", "batch": true, "calls": [call("w"), call("w")], "methods": []}
	refusal := decide([blocking, asking], {"body": body})
	[refusal.refusal, refusal.connection] == ["ask-batch", "a"]
}

test_a_restricted_agent_is_limited_on_a_server_the_gateway_does_not_read if {
	unread := object.union(open, {"hosts": {"server": null}})
	restricted := object.union(question([unread], {}), {"agent": {"restricted": true}})
	decision.outcome == "read-body" with input as restricted
	decide([unread], {}).outcome == "pass"
}

test_a_refusal_says_what_was_wrong_with_the_body if {
	every kind in ["not-sent", "missing", "unreadable"] {
		decide([notes], {"body": {"kind": kind}}).refusal == concat("-", ["body", kind])
	}
}

test_a_request_without_a_server_name_is_refused_for_the_host_it_names if {
	decide([notes], {"host": "api.example.com", "tlsHost": null}) == {
		"outcome": "refuse", "refusal": "server-name-missing", "connection": "notes",
		"host": "api.example.com", "refused": [],
	}
}
