# Table tests of the tool-access decision, run by `opa test` in
# `mise run //helm:check:policy`. Each case is data and an input, and the
# verdict the gate acted on before the decision moved to OPA.
package dam.tool_access_test

import rego.v1

import data.dam.tool_access

host := "mcp.example.com"

modes := ["allow", "ask_always", "ask_once", "block"]

want_of_mode := {"allow": "allow", "ask_always": "ask", "ask_once": "ask", "block": "deny"}

connection(default_mode, rules) := {
	"host": host,
	"default_mode": default_mode,
	"read_tools": ["r_tool"],
	"rules": rules,
}

row(group, tool, operation, mode) := {
	"tool_group": group,
	"tool": tool,
	"operation": operation,
	"mode": mode,
}

mode_rows(other) := [
	row("read", null, null, "allow"),
	row("other", null, null, other),
]

grant_rows(read, other) := [
	row("read", null, null, read),
	row("other", null, null, other),
]

# One Connection c1 on the host, with its Template's default and its mode
# rows, granted to agent-1 with the grant's rows.
one_connection(default_mode, connection_rules, grant_rules) := {
	"version": 7,
	"connections": {"c1": connection(default_mode, connection_rules)},
	"grants": {"agent-1": [{"connection": "c1", "rules": grant_rules}]},
}

call(tool) := {
	"agent": "agent-1",
	"connection": "c1",
	"host": host,
	"tool": tool,
	"operations": [],
	"people": null,
}

decided(d, i) := result if {
	result := tool_access.decision with data.tool_access as d with input as i
}

verdict_of(d, i) := v if {
	v := decided(d, i).verdict
} else := "undefined"

# Every Template default (and none), with no mode row and no grant row: a
# read tool, a tool the server marks as writing, and a tool the read list
# does not name.
template_default_cases := [
	{"default": null, "read": "allow", "other": "allow"},
	{"default": "allow-all", "read": "allow", "other": "allow"},
	{"default": "read-only", "read": "allow", "other": "deny"},
	{"default": "needs-approval", "read": "allow", "other": "ask"},
]

template_default_failures contains [c, tool, got] if {
	some c in template_default_cases
	some tool in ["r_tool", "w_tool", "new_tool"]
	want := {"r_tool": c.read, "w_tool": c.other, "new_tool": c.other}[tool]
	got := verdict_of(one_connection(c.default, [], []), call(tool))
	got != want
}

test_every_template_default if {
	print(template_default_failures)
	count(template_default_failures) == 0
}

# Every mode row of the rule of every other tool, under every Template
# default: the Connection's own mode wins over its Template's default, and
# the read tools are always allowed in a mode.
connection_mode_failures contains [default_mode, other, tool, got] if {
	some default_mode in [null, "allow-all", "read-only", "needs-approval"]
	some other in modes
	some tool in ["r_tool", "w_tool", "new_tool"]
	want := {"r_tool": "allow", "w_tool": want_of_mode[other], "new_tool": want_of_mode[other]}[tool]
	got := verdict_of(one_connection(default_mode, mode_rows(other), []), call(tool))
	got != want
}

test_every_connection_mode if {
	print(connection_mode_failures)
	count(connection_mode_failures) == 0
}

# Every pair of group rules on a grant, under every Connection mode and
# Template default: the grant's rows win, a read tool takes the read rule, and
# every other tool, a new one too, the rule of every other tool.
grant_group_failures contains [read, other, connection_mode, default_mode, tool, got] if {
	some read in modes
	some other in modes
	some connection_mode in ["none", "allow", "block"]
	some default_mode in [null, "read-only"]
	some tool in ["r_tool", "w_tool", "new_tool"]
	connection_rows := {"none": [], "allow": mode_rows("allow"), "block": mode_rows("block")}[connection_mode]
	want := {"r_tool": want_of_mode[read], "w_tool": want_of_mode[other], "new_tool": want_of_mode[other]}[tool]
	got := verdict_of(one_connection(default_mode, connection_rows, grant_rows(read, other)), call(tool))
	got != want
}

test_every_grant_group_rule if {
	print(grant_group_failures)
	count(grant_group_failures) == 0
}

# A rule of one tool on a grant, in every mode, over every pair of group
# rules: the tool's own rule wins over its group's, whichever group it is in,
# and leaves the other tools alone.
tool_rule_failures contains [tool, mode, read, other, got] if {
	some tool in ["r_tool", "w_tool"]
	some mode in modes
	some read in modes
	some other in modes
	rules := array.concat(grant_rows(read, other), [row(null, tool, null, mode)])
	got := verdict_of(one_connection(null, [], rules), call(tool))
	got != want_of_mode[mode]
}

tool_rule_failures contains ["untouched", read, other, got] if {
	some read in modes
	some other in modes
	rules := array.concat(grant_rows(read, other), [row(null, "r_tool", null, "block")])
	got := verdict_of(one_connection(null, [], rules), call("w_tool"))
	got != want_of_mode[other]
}

test_every_tool_rule if {
	print(tool_rule_failures)
	count(tool_rule_failures) == 0
}

test_a_rule_of_one_operation_makes_its_tool_at_least_as_strict if {
	rules := array.concat(grant_rows("allow", "ask_always"), [
		row(null, "w_tool", "close", "block"),
		row(null, "new_tool", "edit", "allow"),
		row(null, "r_tool", "label", "allow"),
	])
	verdict_of(one_connection(null, [], rules), call("w_tool")) == "deny"
	verdict_of(one_connection(null, [], rules), call("new_tool")) == "ask"
	verdict_of(one_connection(null, [], rules), call("r_tool")) == "ask"
}

test_an_operation_rule_folds_into_the_tools_own_rule if {
	rules := array.concat(grant_rows("allow", "allow"), [
		row(null, "w_tool", null, "allow"),
		row(null, "w_tool", "close", "ask_always"),
	])
	verdict_of(one_connection(null, [], rules), call("w_tool")) == "ask"
}

test_rows_without_both_group_rules_block_every_tool if {
	rules := [row(null, "w_tool", null, "allow")]
	verdict_of(one_connection(null, [], rules), call("w_tool")) == "deny"
	verdict_of(one_connection(null, [], rules), call("r_tool")) == "deny"
}

test_ask_once_asks_like_ask_always if {
	rules := grant_rows("ask_once", "ask_once")
	verdict_of(one_connection(null, [], rules), call("r_tool")) == "ask"
	verdict_of(one_connection(null, [], rules), call("w_tool")) == "ask"
}

test_another_agents_grant_does_not_apply if {
	d := object.union(one_connection("allow-all", [], []), {"grants": {
		"agent-1": [{"connection": "c1", "rules": []}],
		"agent-2": [{"connection": "c1", "rules": grant_rows("block", "block")}],
	}})
	verdict_of(d, call("w_tool")) == "allow"
}

# Three Connections granted to agent-1, c1 and c2 on the host and c3 on
# another host, each with the grant rows given.
three_grants(c1, c2, c3) := {
	"version": 7,
	"connections": {
		"c1": connection(null, []),
		"c2": connection(null, []),
		"c3": object.union(connection(null, []), {"host": "other.example.com"}),
	},
	"grants": {"agent-1": [
		{"connection": "c1", "rules": c1},
		{"connection": "c2", "rules": c2},
		{"connection": "c3", "rules": c3},
	]},
}

unnamed(tool) := object.union(call(tool), {"connection": null})

test_a_request_that_names_no_connection_gets_the_strictest_grant_on_the_host if {
	d := three_grants(grant_rows("allow", "ask_always"), grant_rows("allow", "block"), [])
	decision := decided(d, unnamed("w_tool"))
	decision.verdict == "deny"
	[r.connection | some r in decision.rules] == ["c2"]
	verdict_of(d, unnamed("r_tool")) == "allow"
}

test_a_request_that_names_a_connection_gets_its_grant_alone if {
	d := three_grants(grant_rows("allow", "ask_always"), grant_rows("allow", "block"), [])
	decision := decided(d, call("w_tool"))
	decision.verdict == "ask"
	decision.rules[0].connection == "c1"
}

test_a_request_that_names_a_connection_on_another_host_gets_every_grant_on_the_host if {
	d := three_grants(grant_rows("allow", "ask_always"), grant_rows("allow", "ask_always"), grant_rows("block", "block"))
	decision := decided(d, object.union(call("w_tool"), {"connection": "c3"}))
	decision.verdict == "ask"
	[r.connection | some r in decision.rules] == ["c1", "c2"]
}

test_a_grant_on_another_host_does_not_apply if {
	d := three_grants([], [], grant_rows("block", "block"))
	verdict_of(d, unnamed("w_tool")) == "allow"
}

test_a_tie_names_the_first_grant if {
	d := three_grants(grant_rows("allow", "block"), grant_rows("allow", "block"), [])
	decided(d, unnamed("w_tool")).rules[0].connection == "c1"
}

test_the_decision_carries_the_data_version_and_the_deciding_rule if {
	d := decided(one_connection("needs-approval", [], []), call("w_tool"))
	d.version == 7
	d.verdict == "ask"
	d.reason == "the tool \"w_tool\" is asked for by the Template's default tool mode needs-approval"
	d.rules == [{
		"connection": "c1",
		"source": "template",
		"scope": "other",
		"mode": "needs-approval",
		"verdict": "ask",
		"reason": d.reason,
	}]
}

test_the_input_may_carry_operations_and_people if {
	i := object.union(call("w_tool"), {"operations": ["close"], "people": [{"username": "ann", "roles": ["tester"]}]})
	verdict_of(one_connection("read-only", [], []), i) == "deny"
}

test_a_named_connection_the_data_holds_no_grant_of_is_refused if {
	d := decided(one_connection("allow-all", [], []), object.union(call("w_tool"), {"connection": "c9"}))
	d.verdict == "deny"
	d.rules == []
	d.version == 7
}

test_an_agent_the_data_holds_no_grant_of_is_refused if {
	d := decided(one_connection("allow-all", [], []), object.union(unnamed("w_tool"), {"agent": "agent-9"}))
	d.verdict == "deny"
	d.rules == []
}

test_no_data_decides_nothing if {
	not tool_access.decision with input as call("w_tool")
}
