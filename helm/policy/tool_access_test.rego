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

test_the_input_may_carry_people if {
	i := object.union(call("w_tool"), {"operations": ["close"], "people": [{"username": "ann", "roles": ["tester"]}]})
	verdict_of(one_connection("read-only", [], []), i) == "deny"
}

ops_call(tool, operations) := object.union(call(tool), {"operations": operations})

strictest_want(verdicts) := v if {
	top := max([tool_access.strictness[x] | some x in verdicts])
	some v in verdicts
	tool_access.strictness[v] == top
}

own_tool_rows(_, "none") := []

own_tool_rows(tool, mode) := [row(null, tool, null, mode)] if mode != "none"

tool_want(tool, "none", other) := {"r_tool": "allow", "w_tool": want_of_mode[other]}[tool]

tool_want(_, mode, _) := want_of_mode[mode] if mode != "none"

# A rule of one operation, in every mode, under every rule of its tool (its
# own, or none, so its group's) and every rule of every other tool: the call
# of that operation gets the operation's rule, and a call of another
# operation of the same tool its tool's rule.
operation_rule_failures contains [tool, tool_mode, other, mode, op, got] if {
	some tool in ["r_tool", "w_tool"]
	some tool_mode in array.concat(["none"], modes)
	some other in modes
	some mode in modes
	some op in ["close", "label"]
	rules := array.concat(array.concat(grant_rows("allow", other), own_tool_rows(tool, tool_mode)), [row(null, tool, "close", mode)])
	want := {"close": want_of_mode[mode], "label": tool_want(tool, tool_mode, other)}[op]
	got := verdict_of(one_connection(null, [], rules), ops_call(tool, [op]))
	got != want
}

test_a_rule_of_one_operation_decides_that_operation_alone if {
	print(operation_rule_failures)
	count(operation_rule_failures) == 0
}

# A call that does two operations, over every pair of their rules: the
# strictest wins, so both must be allowed for the call to be allowed.
two_operation_failures contains [first, second, got] if {
	some first in modes
	some second in modes
	rules := array.concat(grant_rows("allow", "allow"), [
		row(null, "w_tool", "close", first),
		row(null, "w_tool", "label", second),
	])
	want := strictest_want([want_of_mode[first], want_of_mode[second]])
	got := verdict_of(one_connection(null, [], rules), ops_call("w_tool", ["close", "label"]))
	got != want
}

test_a_call_of_two_operations_needs_both_allowed if {
	print(two_operation_failures)
	count(two_operation_failures) == 0
}

test_two_operations_are_allowed_only_when_both_are if {
	rules := array.concat(grant_rows("allow", "block"), [
		row(null, "w_tool", "close", "allow"),
		row(null, "w_tool", "label", "allow"),
	])
	verdict_of(one_connection(null, [], rules), ops_call("w_tool", ["close", "label"])) == "allow"
	verdict_of(one_connection(null, [], rules), ops_call("w_tool", ["close", "edit"])) == "deny"
}

# An unknown operation, with no rule of its tool, under every pair of group
# rules: the rule of every other tool decides it, for a read tool too. A rule
# of the tool itself, or of the operation named "unknown", never makes it
# looser than that rule.
unknown_operation_failures contains [tool, read, other, got] if {
	some tool in ["r_tool", "w_tool"]
	some read in modes
	some other in modes
	rules := array.concat(grant_rows(read, other), [
		row(null, tool, "close", "allow"),
		row(null, tool, "unknown", "allow"),
	])
	got := verdict_of(one_connection(null, [], rules), ops_call(tool, ["unknown"]))
	got != strictest_want([want_of_mode[other], {"r_tool": want_of_mode[read], "w_tool": want_of_mode[other]}[tool]])
}

unknown_operation_failures contains [tool, own, other, got] if {
	some tool in ["r_tool", "w_tool"]
	some own in modes
	some other in modes
	rules := array.concat(grant_rows("allow", other), [row(null, tool, null, own)])
	got := verdict_of(one_connection(null, [], rules), ops_call(tool, ["unknown"]))
	got != strictest_want([want_of_mode[own], want_of_mode[other]])
}

test_an_unknown_operation_is_decided_by_the_rule_for_every_other_tool if {
	print(unknown_operation_failures)
	count(unknown_operation_failures) == 0
}

test_an_unknown_operation_follows_the_rule_for_every_other_tool_over_a_looser_read_rule if {
	rules := grant_rows("allow", "block")
	verdict_of(one_connection(null, [], rules), ops_call("r_tool", ["unknown"])) == "deny"
	verdict_of(one_connection(null, [], rules), ops_call("r_tool", ["close"])) == "allow"
}

test_an_unknown_operation_under_a_tool_mode_takes_the_rule_of_every_other_tool if {
	verdict_of(one_connection("read-only", [], []), ops_call("r_tool", ["unknown"])) == "deny"
	verdict_of(one_connection("read-only", [], []), ops_call("r_tool", ["close"])) == "allow"
	verdict_of(one_connection(null, mode_rows("ask_always"), []), ops_call("r_tool", ["close", "unknown"])) == "ask"
}

test_the_reason_names_the_deciding_operation if {
	rules := array.concat(grant_rows("allow", "allow"), [row(null, "w_tool", "close", "block")])
	d := decided(one_connection(null, [], rules), ops_call("w_tool", ["label", "close"]))
	d.verdict == "deny"
	d.reason == "the operation \"close\" of the tool \"w_tool\" is blocked by the Agent's rule for this operation"
	d.rules[0].operation == "close"
	d.rules[0].scope == "operation"
}

test_the_reason_of_an_operation_without_a_rule_names_its_tools_rule if {
	rules := array.concat(grant_rows("allow", "ask_always"), [row(null, "w_tool", "close", "block")])
	d := decided(one_connection(null, [], rules), ops_call("w_tool", ["label"]))
	d.verdict == "ask"
	d.reason == "the operation \"label\" of the tool \"w_tool\" is asked for by the Agent's rule for every other tool"
}

test_the_reason_of_an_unknown_operation_names_the_rule_for_every_other_tool if {
	rules := array.concat(grant_rows("allow", "block"), [row(null, "w_tool", null, "allow")])
	d := decided(one_connection(null, [], rules), ops_call("w_tool", ["unknown"]))
	d.verdict == "deny"
	d.reason == "an unknown operation of the tool \"w_tool\" is blocked by the Agent's rule for every other tool"
}

test_operations_on_a_host_with_two_grants_take_the_strictest_grant if {
	d := three_grants(
		array.concat(grant_rows("allow", "allow"), [row(null, "w_tool", "close", "ask_always")]),
		array.concat(grant_rows("allow", "allow"), [row(null, "w_tool", "label", "block")]),
		[],
	)
	verdict_of(d, object.union(unnamed("w_tool"), {"operations": ["close"]})) == "ask"
	verdict_of(d, object.union(unnamed("w_tool"), {"operations": ["close", "label"]})) == "deny"
	verdict_of(d, object.union(unnamed("w_tool"), {"operations": ["edit"]})) == "allow"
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

# A row with its id, and with the remembered answer of an ask_once row.
id_row(id, group, tool, mode) := object.union(row(group, tool, null, mode), {"id": id, "answer": null})

answered_row(id, group, tool, mode, verdict) := object.union(id_row(id, group, tool, mode), {"answer": {
	"verdict": verdict,
	"answered_by": "ann",
	"answered_at": "2026-12-06T10:00:00Z",
}})

test_ask_once_without_an_answer_asks_and_names_the_rule_to_remember if {
	rules := [
		id_row("r-read", "read", null, "allow"),
		id_row("r-other", "other", null, "ask_once"),
	]
	d := decided(one_connection(null, [], rules), call("w_tool"))
	d.verdict == "ask"
	d.rules[0].remember == ["r-other"]
	not d.rules[0].answer
}

test_ask_once_follows_a_remembered_allow if {
	rules := [
		id_row("r-read", "read", null, "allow"),
		answered_row("r-other", "other", null, "ask_once", "allow"),
	]
	d := decided(one_connection(null, [], rules), call("w_tool"))
	d.verdict == "allow"
	d.rules[0].remember == []
	d.rules[0].answer.answered_by == "ann"
	d.reason == "the tool \"w_tool\" is allowed: it was allowed before, by ann at 2026-12-06T10:00:00Z, and the Agent's rule for every other tool remembers that answer"
}

test_ask_once_follows_a_remembered_deny_with_a_reason_that_says_so if {
	rules := [
		id_row("r-read", "read", null, "allow"),
		answered_row("r-other", "other", null, "ask_once", "deny"),
	]
	d := decided(one_connection(null, [], rules), call("w_tool"))
	d.verdict == "deny"
	d.reason == "the tool \"w_tool\" is blocked: it was denied before, by ann at 2026-12-06T10:00:00Z, and the Agent's rule for every other tool remembers that answer"
}

# An answer covers exactly what its rule covers: the answer of the rule of
# every other tool covers a tool the server adds later, not the read tools;
# the answer of one tool's rule covers that tool and no other.
test_an_answer_covers_exactly_its_rule if {
	group_rules := [
		id_row("r-read", "read", null, "ask_once"),
		answered_row("r-other", "other", null, "ask_once", "allow"),
	]
	verdict_of(one_connection(null, [], group_rules), call("w_tool")) == "allow"
	verdict_of(one_connection(null, [], group_rules), call("new_tool")) == "allow"
	verdict_of(one_connection(null, [], group_rules), call("r_tool")) == "ask"

	tool_rules := [
		id_row("r-read", "read", null, "allow"),
		id_row("r-other", "other", null, "ask_once"),
		answered_row("r-w", null, "w_tool", "ask_once", "deny"),
	]
	verdict_of(one_connection(null, [], tool_rules), call("w_tool")) == "deny"
	d := decided(one_connection(null, [], tool_rules), call("new_tool"))
	d.verdict == "ask"
	d.rules[0].remember == ["r-other"]
}

test_an_answer_on_a_rule_that_is_not_ask_once_is_ignored if {
	every mode in ["allow", "ask_always", "block"] {
		rules := [
			id_row("r-read", "read", null, "allow"),
			answered_row("r-other", "other", null, mode, "deny"),
		]
		d := decided(one_connection(null, [], rules), call("w_tool"))
		d.verdict == want_of_mode[mode]
		d.rules[0].remember == []
		not d.rules[0].answer
	}
}

test_ask_always_asks_on_every_call_and_remembers_nothing if {
	rules := [
		id_row("r-read", "read", null, "allow"),
		id_row("r-other", "other", null, "ask_always"),
	]
	d := decided(one_connection(null, [], rules), call("w_tool"))
	d.verdict == "ask"
	d.rules[0].remember == []
}

test_an_ask_once_operation_rule_is_remembered_with_its_tool if {
	rules := [
		id_row("r-read", "read", null, "allow"),
		id_row("r-other", "other", null, "allow"),
		id_row("r-w", null, "w_tool", "ask_once"),
	]
	unanswered := array.concat(rules, [object.union(id_row("r-op", null, "w_tool", "ask_once"), {"operation": "close"})])
	d := decided(one_connection(null, [], unanswered), call("w_tool"))
	d.verdict == "ask"
	d.rules[0].remember == ["r-w", "r-op"]
	answered := array.concat(
		[id_row("r-read", "read", null, "allow"), id_row("r-other", "other", null, "allow"), answered_row("r-w", null, "w_tool", "ask_once", "allow")],
		[object.union(answered_row("r-op", null, "w_tool", "ask_once", "allow"), {"operation": "close"})],
	)
	verdict_of(one_connection(null, [], answered), call("w_tool")) == "allow"
}

test_a_request_on_two_grants_remembers_the_rules_of_both if {
	ask_once := [id_row("a-read", "read", null, "allow"), id_row("a-other", "other", null, "ask_once")]
	ask_once_too := [id_row("b-read", "read", null, "allow"), id_row("b-other", "other", null, "ask_once")]
	d := decided(three_grants(ask_once, ask_once_too, []), unnamed("w_tool"))
	d.verdict == "ask"
	[r.remember | some r in d.rules] == [["a-other"], ["b-other"]]
}

test_a_remembered_allow_does_not_loosen_a_stricter_grant_on_the_host if {
	allowed := [id_row("a-read", "read", null, "allow"), answered_row("a-other", "other", null, "ask_once", "allow")]
	blocking := grant_rows("allow", "block")
	verdict_of(three_grants(allowed, blocking, []), unnamed("w_tool")) == "deny"
}

op_row(id, tool, operation, mode) := object.union(id_row(id, null, tool, mode), {"operation": operation})

answered_op_row(id, tool, operation, mode, verdict) := object.union(answered_row(id, null, tool, mode, verdict), {"operation": operation})

# The close operation of w_tool asks once, label is blocked, and every other
# tool is allowed: a close asks and names its own row to remember; after a
# remembered allow, a close goes through while a label follows its own rule.
test_ask_once_on_one_operation if {
	base := [id_row("r-read", "read", null, "allow"), id_row("r-other", "other", null, "allow")]
	unanswered_rules := array.concat(base, [op_row("r-close", "w_tool", "close", "ask_once"), op_row("r-label", "w_tool", "label", "block")])
	asked := decided(one_connection(null, [], unanswered_rules), ops_call("w_tool", ["close"]))
	asked.verdict == "ask"
	asked.rules[0].operation == "close"
	asked.rules[0].remember == ["r-close"]
	asked.reason == "the operation \"close\" of the tool \"w_tool\" is asked for by the Agent's rule for this operation"

	allowed_rules := array.concat(base, [answered_op_row("r-close", "w_tool", "close", "ask_once", "allow"), op_row("r-label", "w_tool", "label", "block")])
	allowed := decided(one_connection(null, [], allowed_rules), ops_call("w_tool", ["close"]))
	allowed.verdict == "allow"
	allowed.rules[0].answer.verdict == "allow"
	allowed.rules[0].remember == []
	verdict_of(one_connection(null, [], allowed_rules), ops_call("w_tool", ["label"])) == "deny"
	verdict_of(one_connection(null, [], allowed_rules), ops_call("w_tool", ["edit"])) == "allow"
}

test_a_remembered_deny_of_an_operation_says_it_was_denied_before if {
	rules := [
		id_row("r-read", "read", null, "allow"),
		id_row("r-other", "other", null, "allow"),
		answered_op_row("r-close", "w_tool", "close", "ask_once", "deny"),
	]
	d := decided(one_connection(null, [], rules), ops_call("w_tool", ["close"]))
	d.verdict == "deny"
	d.rules[0].operation == "close"
	d.reason == "the operation \"close\" of the tool \"w_tool\" is blocked: it was denied before, by ann at 2026-12-06T10:00:00Z, and the Agent's rule for this operation remembers that answer"
}

# The same call of a Restricted Agent, as the gate marks it in the input.
restricted_call(i) := object.union(i, {"restricted": true})

# On a Restricted Agent nobody may leave an allowance that is remembered: an
# ask_once row with a remembered allow asks, as if it had no answer, and the
# decision names no row to remember and no answer.
test_a_restricted_agent_does_not_follow_a_remembered_allow if {
	rules := [
		id_row("r-read", "read", null, "allow"),
		answered_row("r-other", "other", null, "ask_once", "allow"),
	]
	d := decided(one_connection(null, [], rules), restricted_call(call("w_tool")))
	d.verdict == "ask"
	d.rules[0].remember == []
	not d.rules[0].answer
	d.reason == "the tool \"w_tool\" is asked for by the Agent's rule for every other tool"
}

test_an_ask_once_rule_of_a_restricted_agent_names_no_rule_to_remember if {
	rules := [
		id_row("r-read", "read", null, "allow"),
		id_row("r-other", "other", null, "ask_once"),
		op_row("r-close", "w_tool", "close", "ask_once"),
	]
	whole := decided(one_connection(null, [], rules), restricted_call(call("w_tool")))
	whole.verdict == "ask"
	whole.rules[0].remember == []
	one := decided(one_connection(null, [], rules), restricted_call(ops_call("w_tool", ["close"])))
	one.verdict == "ask"
	one.rules[0].remember == []
}

# A call of two operations, the first allowed by its own rule and the second
# by a remembered allow: the remembered one asks on a Restricted Agent, so the
# call asks, whichever operation the decision would have named.
test_a_restricted_agent_asks_when_any_operation_was_allowed_by_an_answer if {
	rules := [
		id_row("r-read", "read", null, "allow"),
		id_row("r-other", "other", null, "allow"),
		op_row("r-label", "w_tool", "label", "allow"),
		answered_op_row("r-close", "w_tool", "close", "ask_once", "allow"),
	]
	verdict_of(one_connection(null, [], rules), ops_call("w_tool", ["label", "close"])) == "allow"
	d := decided(one_connection(null, [], rules), restricted_call(ops_call("w_tool", ["label", "close"])))
	d.verdict == "ask"
	d.rules[0].operation == "close"
	d.rules[0].remember == []
	verdict_of(one_connection(null, [], rules), restricted_call(ops_call("w_tool", ["label"]))) == "allow"
}

# A remembered deny opens nothing, so it still refuses on a Restricted Agent,
# with the reason that says it was denied before.
test_a_restricted_agent_still_follows_a_remembered_deny if {
	rules := [
		id_row("r-read", "read", null, "allow"),
		answered_row("r-other", "other", null, "ask_once", "deny"),
	]
	d := decided(one_connection(null, [], rules), restricted_call(call("w_tool")))
	d.verdict == "deny"
	d.rules[0].answer.verdict == "deny"
	d.reason == "the tool \"w_tool\" is blocked: it was denied before, by ann at 2026-12-06T10:00:00Z, and the Agent's rule for every other tool remembers that answer"
}

# Only the gate's own mark counts: an input that says anything else is the
# input of an ordinary Agent.
test_an_input_that_is_not_marked_restricted_follows_its_answers if {
	rules := [
		id_row("r-read", "read", null, "allow"),
		answered_row("r-other", "other", null, "ask_once", "allow"),
	]
	every mark in [false, null, "true"] {
		verdict_of(one_connection(null, [], rules), object.union(call("w_tool"), {"restricted": mark})) == "allow"
	}
}

# A call of two operations that both ask once remembers both rows, so its one
# answer covers the call; an operation without a rule of its own follows its
# tool's ask_once rule and remembers that row.
test_a_call_of_two_ask_once_operations_remembers_both if {
	rules := [
		id_row("r-read", "read", null, "allow"),
		id_row("r-other", "other", null, "allow"),
		id_row("r-tool", null, "w_tool", "ask_once"),
		op_row("r-close", "w_tool", "close", "ask_once"),
	]
	d := decided(one_connection(null, [], rules), ops_call("w_tool", ["close", "label"]))
	d.verdict == "ask"
	d.rules[0].remember == ["r-close", "r-tool"]
}

test_an_unknown_operation_remembers_the_rule_that_asked if {
	rules := [
		id_row("r-read", "read", null, "allow"),
		id_row("r-other", "other", null, "ask_once"),
	]
	d := decided(one_connection(null, [], rules), ops_call("w_tool", ["unknown"]))
	d.verdict == "ask"
	d.rules[0].remember == ["r-other"]
}

# The company security policy's rules. agent-1 has Sentry on; each rule must
# be met by every person the Agent acts for, and nobody meets none.
alice := {"username": "alice", "roles": ["developer"]}

bob := {"username": "bob", "roles": ["tester"]}

company_rule(text, operations, agents, roles) := {
	"id": text,
	"text": text,
	"operations": operations,
	"agents": agents,
	"roles": roles,
}

close_rule := company_rule("Only testers may close issues.", [{"host": host, "tool": "w_tool", "operation": "close"}], [], ["tester"])

agent_rule := company_rule("The QA agent is used by testers only.", [], ["agent-1"], ["tester"])

with_company(d, rules) := object.union(d, {
	"company": {"version": 3, "rules": rules},
	"sentry_agents": {"agent-1": true},
})

allowing := one_connection(null, [], grant_rows("allow", "allow"))

as_people(i, people) := object.union(i, {"people": people})

test_an_operation_rule_refuses_a_developer if {
	d := decided(with_company(allowing, [close_rule]), as_people(ops_call("w_tool", ["close"]), [alice]))
	d.verdict == "deny"
	d.rules[0].source == "company"
	d.rules[0].connection == "c1"
	d.rules[0].operation == "close"
	d.rules[0].company == {"rule": "Only testers may close issues.", "text": "Only testers may close issues.", "person": "alice", "roles": ["tester"]}
	d.reason == "the operation \"close\" of the tool \"w_tool\" is blocked by the company security policy, which says: \"Only testers may close issues.\", and alice does not hold tester"
}

test_an_operation_rule_allows_a_tester if {
	d := decided(with_company(allowing, [close_rule]), as_people(ops_call("w_tool", ["close"]), [bob]))
	d.verdict == "allow"
}

test_an_operation_rule_leaves_other_operations_alone if {
	d := decided(with_company(allowing, [close_rule]), as_people(ops_call("w_tool", ["label"]), [alice]))
	d.verdict == "allow"
}

test_an_operation_rule_covers_an_unknown_operation if {
	d := decided(with_company(allowing, [close_rule]), as_people(ops_call("w_tool", ["unknown"]), [alice]))
	d.verdict == "deny"
}

test_an_operation_rule_names_its_host if {
	other := company_rule("Only testers close.", [{"host": "other.example.com", "tool": "w_tool", "operation": null}], [], ["tester"])
	d := decided(with_company(allowing, [other]), as_people(ops_call("w_tool", ["close"]), [alice]))
	d.verdict == "allow"
}

test_an_agent_rule_refuses_a_developer_on_every_operation if {
	every i in [call("r_tool"), call("w_tool"), ops_call("w_tool", ["label"]), ops_call("w_tool", ["close"])] {
		d := decided(with_company(allowing, [agent_rule]), as_people(i, [alice]))
		d.verdict == "deny"
		d.rules[0].company.text == "The QA agent is used by testers only."
	}
}

test_an_agent_rule_allows_a_tester if {
	d := decided(with_company(allowing, [agent_rule]), as_people(call("w_tool"), [bob]))
	d.verdict == "allow"
}

test_an_agent_rule_leaves_another_agent_alone if {
	other := company_rule("The QA agent is used by testers only.", [], ["agent-2"], ["tester"])
	d := decided(with_company(allowing, [other]), as_people(call("w_tool"), [alice]))
	d.verdict == "allow"
}

test_two_people_get_only_what_both_may_do if {
	d := decided(with_company(allowing, [close_rule]), as_people(ops_call("w_tool", ["close"]), [bob, alice]))
	d.verdict == "deny"
	d.rules[0].company.person == "alice"
	both := decided(with_company(allowing, [close_rule]), as_people(ops_call("w_tool", ["label"]), [bob, alice]))
	both.verdict == "allow"
}

test_nobody_meets_no_rule if {
	every people in [null, []] {
		d := decided(with_company(allowing, [close_rule]), as_people(ops_call("w_tool", ["close"]), people))
		d.verdict == "deny"
		d.rules[0].company.person == null
		endswith(d.reason, "and nobody signed in is behind this call")
	}
}

test_nobody_is_not_refused_by_a_rule_that_does_not_cover_the_call if {
	d := decided(with_company(allowing, [close_rule]), ops_call("w_tool", ["label"]))
	d.verdict == "allow"
}

test_a_rule_of_several_roles_takes_any_one if {
	both := company_rule("Developers and testers may comment.", [{"host": host, "tool": "w_tool", "operation": null}], [], ["developer", "tester"])
	d := decided(with_company(allowing, [both]), as_people(call("w_tool"), [alice, bob]))
	d.verdict == "allow"
	nobody := decided(with_company(allowing, [both]), as_people(call("w_tool"), [{"username": "carol", "roles": []}]))
	nobody.reason == "the tool \"w_tool\" is blocked by the company security policy, which says: \"Developers and testers may comment.\", and carol holds none of developer, tester"
}

test_company_rules_decide_only_agents_with_sentry_on if {
	off := object.union(allowing, {"company": {"version": 3, "rules": [agent_rule]}, "sentry_agents": {"agent-2": true}})
	d := decided(off, as_people(call("w_tool"), [alice]))
	d.verdict == "allow"
}

test_an_ask_a_company_rule_refuses_is_a_deny if {
	asking := one_connection(null, [], grant_rows("allow", "ask_once"))
	d := decided(with_company(asking, [close_rule]), as_people(ops_call("w_tool", ["close"]), [alice]))
	d.verdict == "deny"
	d.rules[0].source == "company"
	d.rules[0].remember == []
	tester := decided(with_company(asking, [close_rule]), as_people(ops_call("w_tool", ["close"]), [bob]))
	tester.verdict == "ask"
}

test_a_remembered_allow_a_company_rule_refuses_is_a_deny if {
	rules := [
		row("read", null, null, "allow"),
		object.union(row("other", null, null, "ask_once"), {"id": "r-other", "answer": {"verdict": "allow", "answered_by": "ann", "answered_at": "2026-12-06T10:00:00Z"}}),
	]
	d := decided(with_company(one_connection(null, [], rules), [close_rule]), as_people(ops_call("w_tool", ["close"]), [alice]))
	d.verdict == "deny"
	d.rules[0].source == "company"
}

test_a_tool_rule_deny_keeps_its_own_reason if {
	rules := array.concat(grant_rows("allow", "allow"), [row(null, "w_tool", "close", "block")])
	d := decided(with_company(one_connection(null, [], rules), [close_rule]), as_people(ops_call("w_tool", ["close"]), [alice]))
	d.verdict == "deny"
	d.reason == "the operation \"close\" of the tool \"w_tool\" is blocked by the Agent's rule for this operation"
}

test_stale_data_stays_refused_with_company_rules if {
	d := decided(with_company(allowing, [close_rule]), object.union(as_people(ops_call("w_tool", ["close"]), [bob]), {"connection": "c-other"}))
	d.verdict == "deny"
	d.rules == []
}

# An owner may make a rule a company rule covers stricter, in any direction
# among the stricter modes, and no owner mode loosens the company rule: the
# strictest verdict wins across sources. For each owner mode of the covered
# operation (close), and of every tool of an Agent a company rule covers, a
# developer is always refused by the company rule, and a tester gets the
# owner's own verdict, an ask once's remembered answer included.
owner_mode_cases := [
	{"mode": "allow", "answer": null, "tester": "allow"},
	{"mode": "ask_always", "answer": null, "tester": "ask"},
	{"mode": "ask_once", "answer": null, "tester": "ask"},
	{"mode": "ask_once", "answer": "allow", "tester": "allow"},
	{"mode": "ask_once", "answer": "deny", "tester": "deny"},
	{"mode": "block", "answer": null, "tester": "deny"},
]

owner_row(id, tool, operation, c) := r if {
	c.answer == null
	r := object.union(id_row(id, null, tool, c.mode), {"operation": operation})
} else := answered_op_row(id, tool, operation, c.mode, c.answer)

owner_rules_of_close(c) := array.concat(grant_rows("allow", "allow"), [owner_row("r-close", "w_tool", "close", c)])

owner_group_row(id, group, c) := r if {
	c.answer == null
	r := id_row(id, group, null, c.mode)
} else := answered_row(id, group, null, c.mode, c.answer)

owner_rules_of_agent(c) := [id_row("r-read", "read", null, "allow"), owner_group_row("r-other", "other", c)]

owner_mode_failures contains [scope, c, person.username, got] if {
	some scope in ["operation", "agent"]
	some c in owner_mode_cases
	some person in [alice, bob]
	d := {
		"operation": with_company(one_connection(null, [], owner_rules_of_close(c)), [close_rule]),
		"agent": with_company(one_connection(null, [], owner_rules_of_agent(c)), [agent_rule]),
	}[scope]
	i := {
		"operation": as_people(ops_call("w_tool", ["close"]), [person]),
		"agent": as_people(call("w_tool"), [person]),
	}[scope]
	want := {"alice": "deny", "bob": c.tester}[person.username]
	got := verdict_of(d, i)
	got != want
}

test_no_owner_mode_loosens_a_company_rule if {
	print(owner_mode_failures)
	count(owner_mode_failures) == 0
}

# The developer's refusal under every owner mode but Block is the company
# rule's; under Block it is the owner's own, which keeps its reason.
test_the_company_rule_refuses_the_developer_under_every_looser_owner_mode if {
	looser := [c | some c in owner_mode_cases; c.tester != "deny"]
	count(looser) == 4
	every c in looser {
		d := decided(with_company(one_connection(null, [], owner_rules_of_close(c)), [close_rule]), as_people(ops_call("w_tool", ["close"]), [alice]))
		d.rules[0].source == "company"
	}
}
