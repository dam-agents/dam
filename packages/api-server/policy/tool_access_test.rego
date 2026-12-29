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
		{"tool": "notes_read", "arguments": {}, "argumentsKey": 7},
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

# --- Rules on the arguments of a call ----------------------------------------

is_in(key, values) := {"key": key, "operator": "In", "values": values}

exists(key) := {"key": key, "operator": "Exists"}

rule(outcome, expressions) := {"rule": outcome, "matchExpressions": expressions}

calls_w(arguments) := [{"tool": "w", "arguments": arguments}]

# A grant that asks before it writes, with this entry for the tool "w".
writer(entry) := grant("w", {"toolAccess": access("allow", "ask", {"w": entry})})

# The rule that grant gives a call of "w".
given(entry, arguments) := {"pass": "allow", "hold": "ask", "refuse": "block"}[ask([writer(entry)], calls_w(arguments)).outcome]

# The decision about one call of a Restricted Agent.
restricted(g, calls) := d if {
	d := decision with input as object.union(
		question([g], {"body": {"kind": "mcp", "batch": false, "calls": calls, "methods": []}}),
		{"agent": {"restricted": true}},
	)
}

# The operators that hold for these arguments, with "x", 1, false and "" as values.
holding := [
	[{"In", "AnyIn", "AllIn", "Exists"}, [{"a": "x"}, {"a": 1}, {"a": false}, {"a": ""}]],
	[
		{"NotIn", "AnyNotIn", "AllNotIn", "Exists"},
		[{"a": "X"}, {"a": " x "}, {"a": "1"}, {"a": true}, {"a": 0}, {"a": ["y", "X", "1"]}, {"a": [null]}, {"a": [["x"]]}],
	],
	[{"NotIn", "AnyIn", "AllIn", "Exists"}, [{"a": ["x"]}, {"a": ["x", 1, false]}]],
	[{"NotIn", "AnyIn", "AnyNotIn", "Exists"}, [{"a": ["y", "x"]}, {"a": ["x", ["x"]]}, {"a": [true, false]}]],
	[{"NotIn", "AllIn", "AllNotIn", "Exists"}, [{"a": []}]],
	[{"NotIn", "Exists"}, [{"a": null}, {"a": {"a": "x"}}]],
	[{"NotIn", "DoesNotExist"}, [{}, {"a b": "x"}]],
	# A server may read these names as "a", and another may not, so both hold.
	[{"In", "NotIn", "AnyIn", "AllIn", "Exists", "DoesNotExist"}, [{"A": "x"}, {"_A-": "x"}]],
]

# One test for each operator, so that each stays well inside the time a test may take.
holds_exactly(operator) if {
	every group in holding {
		[holds, calls] := group
		every arguments in calls {
			expression := object.filter(
				{"key": "a", "operator": operator, "values": ["x", 1, false, ""]},
				{true: ["key", "operator"], false: ["key", "operator", "values"]}[operator in {"Exists", "DoesNotExist"}],
			)
			given({"when": [rule("block", [expression])]}, arguments) == {true: "block", false: "ask"}[operator in holds]
		}
	}
}

test_the_table_names_every_operator if count(union({operators | some [operators, _] in holding})) == 8

test_in_holds_for_exact_values if holds_exactly("In")

test_not_in_holds_for_exact_values if holds_exactly("NotIn")

test_any_in_holds_for_exact_values if holds_exactly("AnyIn")

test_all_in_holds_for_exact_values if holds_exactly("AllIn")

test_any_not_in_holds_for_exact_values if holds_exactly("AnyNotIn")

test_all_not_in_holds_for_exact_values if holds_exactly("AllNotIn")

test_exists_holds_for_exact_values if holds_exactly("Exists")

test_does_not_exist_holds_for_exact_values if holds_exactly("DoesNotExist")

# A server may read a call's names exactly, in any letter case, or also ignoring
# dashes and underscores. The call gets the strictest rule of the three readings.
test_a_call_gets_the_strictest_rule_of_the_ways_its_names_can_be_read if {
	blocks := {"when": [rule("block", [is_in("state", ["closed"])])]}
	every name in ["state", "State", "STATE", "st_ate", "S-TATE"] {
		given(blocks, {name: "closed"}) == "block"
	}
	given(blocks, {"State": "open"}) == "ask"
	given({"when": [rule("block", [exists("x"), {"key": "y_z", "operator": "DoesNotExist"}])]}, {"X": 1, "yz": 1}) == "block"
	ask([writer(blocks)], calls_w({"State": "closed"})).by == [is_in("state", ["closed"])]
	given({"rule": "allow", "when": [rule("ask", [is_in("state", ["closed"])])]}, {"State": "closed"}) == "ask"
	allows := {"when": [rule("allow", [is_in("draft", [true])])]}
	given(allows, {"draft": true}) == "allow"
	every name in ["Draft", "dr_aft"] {
		given(allows, {name: true}) == "ask"
	}

	# Two names one reading cannot tell apart are blocked where a rule reads that name.
	given({"when": [rule("allow", [exists("pull_number")])]}, {"pullNumber": 1, "pull_number": 2}) == "block"
	given(allows, {"Draft": true, "pullNumber": 1, "pull_number": 2}) == "ask"
	elsewhere := grant("e", {
		"toolAccess": access("allow", "ask", {"w": {"when": [rule("block", [exists("b")])]}}),
		"hosts": {"server": "elsewhere.example.com", "mcp": "elsewhere.example.com"},
	})
	ask([writer(allows), elsewhere], calls_w({"Draft": true, "B": 1, "b_": 2})).outcome == "hold"
	other := {"w": allows, "other": {"when": [rule("block", [exists("b")])]}}
	ask([grant("w", {"toolAccess": access("allow", "ask", other)})], calls_w({"Draft": true, "B": 1, "b_": 2})).outcome == "hold"
	given({"when": [rule("allow", [exists("pull_number")]), rule("block", [exists("pullNumber")])]}, {"pull_number": 1}) == "block"
}

# The gate reads the key of a call's arguments in any letter case, and a server
# may read it only as "arguments", so it would see none. Where the tool has
# argument rules, a call that spells the key otherwise is blocked.
test_a_call_that_spells_its_arguments_key_otherwise_is_blocked_where_rules_read_them if {
	allows := {"when": [rule("allow", [is_in("branch", ["scratch"])])]}
	sent := {"tool": "w", "arguments": {"branch": "scratch"}}
	ask([writer(allows)], [sent]).outcome == "pass"
	ask([writer(allows)], [object.union(sent, {"argumentsKey": "arguments"})]).outcome == "pass"
	every key in ["Arguments", "ARGUMENTS"] {
		ask([writer(allows)], [object.union(sent, {"argumentsKey": key})]).outcome == "refuse"
	}
	ask([writer({"rule": "allow"})], [object.union(sent, {"argumentsKey": "Arguments"})]).outcome == "pass"
}

test_all_expressions_of_a_rule_hold_and_any_rule_matches if {
	entry := {"when": [
		rule("allow", [is_in("repo", ["notes"])]),
		rule("allow", [is_in("title", ["hello"]), exists("draft")]),
	]}
	given(entry, {"repo": "notes", "title": "bye"}) == "allow"
	given(entry, {"title": "hello"}) == "ask"
	given(entry, {"title": "hello", "draft": true}) == "allow"
	other := grant("w", {"toolAccess": access("allow", "ask", {"other": entry})})
	ask([other], calls_w({"repo": "notes"})).outcome == "hold"
}

test_the_strictest_matching_rule_holds_whatever_the_order_or_the_tools_own if {
	every own in ["allow", "ask", "block"] {
		every pair in [["allow", "ask"], ["ask", "block"], ["allow", "block"]] {
			every order in [pair, array.reverse(pair)] {
				given({"rule": own, "when": [rule(outcome, [exists("a")]) | some outcome in order]}, {"a": 1}) == pair[1]
			}
		}
		given({"rule": own, "when": [rule("allow", [exists("a")])]}, {"a": 1}) == "allow"
		given({"rule": own, "when": [rule("allow", [exists("a")])]}, {}) == own
	}
}

test_an_argument_rule_never_lifts_what_holds_beside_it if {
	allows := {"when": [rule("allow", [is_in("c", ["C1"])])]}
	c1 := {"c": "C1"}
	ask([writer(allows)], calls_w(c1)).outcome == "pass"
	ask([writer(allows), asking], calls_w(c1)).outcome == "hold"

	# A channel limit stays.
	read_c1 := [{"tool": "notes_read", "arguments": c1}]
	reader := grant("r", {
		"toolAccess": access("ask", "ask", {"notes_read": allows}),
		"template": {"toolAccess": {"readTools": ["notes_read"], "channelReads": {"notes_read": "c"}}},
	})
	ask([object.union(reader, {"channels": ["C1"]})], read_c1).outcome == "pass"
	ask([object.union(reader, {"channels": ["C2"]})], read_c1).refusal == "channel-call"

	# A Restricted Agent's write still asks, and the rule is named only where it changed something.
	restricted(reader, read_c1).outcome == "pass"
	restricted(writer(object.union(allows, {"rule": "block"})), calls_w(c1)).by == [is_in("c", ["C1"])]
	every entry in [allows, object.union(allows, {"rule": "allow"})] {
		restricted(writer(entry), calls_w(c1)).outcome == "hold"
		not restricted(writer(entry), calls_w(c1)).by
	}
}

test_a_grant_that_allows_all_but_some_calls_has_its_body_read if {
	every entry in [{"when": [rule("block", [exists("a")])]}, {"rule": "block"}] {
		decide([grant("g", {"toolAccess": access("allow", "allow", {"w": entry})})], {}).outcome == "read-body"
	}
}

test_a_decision_carries_the_expressions_that_gave_it if {
	entry := {"rule": "allow", "when": [
		rule("allow", [exists("a")]),
		rule("ask", [exists("a")]),
		rule("block", [exists("b")]),
		rule("block", [exists("c")]),
	]}
	ask([writer(entry)], calls_w({"a": 1})).by == [exists("a")]
	ask([writer(entry)], calls_w({"a": 1, "c": 1})).by == [exists("c")]
	not ask([writer(entry)], [call("other")]).by
	not ask([writer(object.union(entry, {"rule": "block"}))], calls_w({"b": 1})).by
}

# A call blocked for how it spells a name or its arguments key says so, so the
# Agent can send it again; where the tool's own rule blocks, that is the reason.
test_a_block_for_a_spelling_says_which if {
	allows := {"when": [rule("allow", [exists("pull_number"), exists("draft")])]}
	twice := ask([writer(allows)], calls_w({"pullNumber": 1, "pull_number": 2, "draft": true}))
	twice.outcome == "refuse"
	twice.spelled == {"kind": "twice", "names": ["pull_number"]}
	not twice.by
	keyed := ask([writer(allows)], [{"tool": "w", "arguments": {"pull_number": 1}, "argumentsKey": "Arguments"}])
	keyed.spelled == {"kind": "arguments"}
	not ask([writer(object.union(allows, {"rule": "block"}))], calls_w({"pullNumber": 1, "pull_number": 2})).spelled
	not ask([writer({"when": [rule("block", [exists("b")])]})], calls_w({"b": 1})).spelled
}

test_an_argument_rule_the_policy_cannot_read_gives_no_decision if {
	good := rule("block", [is_in("a", ["x"])])
	given({"rule": "allow", "when": [good]}, {}) == "allow"
	expressions := [
		{"key": "a", "operator": "In"},
		{"key": "a", "operator": "In", "values": []},
		{"key": "a", "operator": "AnyIn", "values": "x"},
		{"key": ["a"], "operator": "In", "values": ["x"]},
		{"key": "a", "operator": "In", "values": ["x"], "unless": 1},
		{"key": "a", "operator": "Gt", "values": ["x"]},
		{"key": "a", "operator": "Exists", "values": ["x"]},
		{"key": ["a"], "operator": "Exists"},
	]
	changes := [{"rule": "deny"}, {"unless": []}, {"matchExpressions": []}, {"matchExpressions": {"a": is_in("a", ["x"])}}]
	rules := array.concat([object.union(good, change) | some change in changes], [rule("block", [e]) | some e in expressions])
	entries := array.concat([{"when": [r]} | some r in rules], [7, {"when": {}}, {"rule": "deny"}, {"if": []}])
	every entry in entries {
		not given(entry, {})
	}
}
