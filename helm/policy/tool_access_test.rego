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

# A rule from the Agent's description names it as the rule's source, with the
# description's own words; a rule a person set names who set it. A person's
# rule of the same scope is never stored beside a description's, so the
# policy decides from the one row there is.
described_row(tool, operation, mode, reason) := object.union(row(null, tool, operation, mode), {
	"origin": "description",
	"reason": reason,
	"updated_by": "sentry",
})

test_a_rule_from_the_description_quotes_it if {
	rules := array.concat(grant_rows("allow", "allow"), [described_row("w_tool", "close", "block", "Never closes issues.")])
	d := decided(one_connection(null, [], rules), ops_call("w_tool", ["close"]))
	d.verdict == "deny"
	d.rules[0].set_from == {"origin": "description", "reason": "Never closes issues.", "by": "sentry"}
	d.reason == "the operation \"close\" of the tool \"w_tool\" is blocked by the Agent's rule for this operation, from the Agent's description: \"Never closes issues.\""
}

test_a_rule_a_person_set_names_who_set_it if {
	rules := array.concat(grant_rows("allow", "allow"), [object.union(row(null, "w_tool", null, "block"), {"origin": "user", "reason": null, "updated_by": "ann"})])
	d := decided(one_connection(null, [], rules), call("w_tool"))
	d.verdict == "deny"
	d.rules[0].set_from == {"origin": "user", "reason": null, "by": "ann"}
	d.reason == "the tool \"w_tool\" is blocked by the Agent's rule for this tool"
}

test_the_source_is_the_row_that_gave_the_verdict if {
	rules := array.concat(grant_rows("allow", "allow"), [
		described_row("w_tool", "label", "allow", "Labels issues."),
		described_row("w_tool", "close", "block", "Never closes issues."),
	])
	d := decided(one_connection(null, [], rules), ops_call("w_tool", ["label", "close"]))
	d.rules[0].set_from.reason == "Never closes issues."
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
	rules := array.concat(grant_rows("allow", "allow"), [described_row("w_tool", "close", "block", "Never closes issues.")])
	d := decided(with_company(one_connection(null, [], rules), [close_rule]), as_people(ops_call("w_tool", ["close"]), [alice]))
	d.verdict == "deny"
	d.rules[0].set_from.origin == "description"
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

# Policies that grant and restrict. A rule of the company security policy or
# of the Agent's own policy is a grant or a restrict. For each operation the
# tool rules give the base; a grant whose roles every person holds opens it,
# unless a rule a person set is stricter; a restrict refuses it for anyone
# holding none of its roles. agent-1 is qa-signoff, agent-2 the workbench,
# both with Sentry on and the same grant of c1.
carol := {"username": "carol", "roles": []}

granting(rule) := object.union(rule, {"kind": "grant"})

restricting(rule) := object.union(rule, {"kind": "restrict"})

op_of(operation) := [{"host": host, "tool": "w_tool", "operation": operation}]

company_grants_label := granting(company_rule("Developers and testers may label issues.", op_of("label"), [], ["developer", "tester"]))

company_restricts_close := restricting(company_rule("Only testers close an issue.", op_of("close"), [], ["tester"]))

company_grants_testers_close := granting(company_rule("Testers may close issues.", op_of("close"), [], ["tester"]))

agent_rule_of(kind, text, operations, roles) := {
	"id": text,
	"kind": kind,
	"text": text,
	"operations": operations,
	"roles": roles,
}

agent_grants_developers_close := agent_rule_of("grant", "Developers may close issues.", op_of("close"), ["developer"])

agent_restricts_label := agent_rule_of("restrict", "Only testers label issues.", op_of("label"), ["tester"])

with_policies(d, company, agent) := object.union(d, {
	"company": {"version": 3, "rules": company},
	"agent_policies": {"agent-1": {"version": 1, "rules": agent}},
	"sentry_agents": {"agent-1": true, "agent-2": true},
})

two_agents(rules) := {
	"version": 7,
	"connections": {"c1": connection(null, [])},
	"grants": {
		"agent-1": [{"connection": "c1", "rules": rules}],
		"agent-2": [{"connection": "c1", "rules": rules}],
	},
}

describing(mode_of_label, mode_of_close) := array.concat(grant_rows("allow", "allow"), [
	described_row("w_tool", "label", mode_of_label, "It never relabels issues."),
	described_row("w_tool", "close", mode_of_close, "It never closes issues."),
])

by(i, people) := as_people(i, people)

on_agent(i, agent) := object.union(i, {"agent": agent})

# Every example of the plan, as {data, input, want}: the verdict, and what
# decided it (the policy rule's source, or the grant's set_from origin).
plan_examples := {
	"qa-signoff label: the description blocks it, the company grants it to developers and testers: allowed for them": {
		"d": with_policies(two_agents(describing("block", "block")), [company_grants_label], []),
		"cases": [
			{"people": [alice], "want": "allow"},
			{"people": [bob], "want": "allow"},
			{"people": [alice, bob], "want": "allow"},
			{"people": [carol], "want": "deny"},
		],
		"op": "label",
		"agent": "agent-1",
	},
	"workbench close: the description blocks it, the company restricts it to testers: still blocked": {
		"d": with_policies(two_agents(describing("allow", "block")), [company_restricts_close], []),
		"cases": [
			{"people": [bob], "want": "deny"},
			{"people": [alice], "want": "deny"},
		],
		"op": "close",
		"agent": "agent-2",
	},
	"agent policy grants close to developers, company restricts close to testers: a developer is refused": {
		"d": with_policies(two_agents(describing("allow", "block")), [company_restricts_close], [agent_grants_developers_close]),
		"cases": [
			{"people": [alice], "want": "deny"},
			{"people": [bob], "want": "deny"},
			{"people": [{"username": "dana", "roles": ["developer", "tester"]}], "want": "allow"},
		],
		"op": "close",
		"agent": "agent-1",
	},
	"company grants label to developers and testers, qa-signoff restricts label to testers: a developer is refused on qa-signoff": {
		"d": with_policies(two_agents(describing("block", "block")), [company_grants_label], [agent_restricts_label]),
		"cases": [
			{"people": [alice], "want": "deny"},
			{"people": [bob], "want": "allow"},
		],
		"op": "label",
		"agent": "agent-1",
	},
	"the same, on the workbench: a developer is allowed": {
		"d": with_policies(two_agents(describing("block", "block")), [company_grants_label], [agent_restricts_label]),
		"cases": [
			{"people": [alice], "want": "allow"},
			{"people": [bob], "want": "allow"},
		],
		"op": "label",
		"agent": "agent-2",
	},
	"the owner blocks close, the company grants testers close: blocked": {
		"d": with_policies(two_agents(array.concat(grant_rows("allow", "allow"), [object.union(row(null, "w_tool", "close", "block"), {"origin": "user", "reason": null, "updated_by": "ann"})])), [company_grants_testers_close], []),
		"cases": [{"people": [bob], "want": "deny"}],
		"op": "close",
		"agent": "agent-1",
	},
}

plan_example_failures contains [name, c.people, got] if {
	some name, example in plan_examples
	some c in example.cases
	i := by(on_agent(ops_call("w_tool", [example.op]), example.agent), c.people)
	got := verdict_of(example.d, i)
	got != c.want
}

test_every_example_of_the_plan if {
	print(plan_example_failures)
	count(plan_example_failures) == 0
}

test_a_grant_that_opens_a_call_names_its_policy_and_sentence if {
	d := decided(with_policies(two_agents(describing("block", "block")), [company_grants_label], []), by(ops_call("w_tool", ["label"]), [alice]))
	d.verdict == "allow"
	d.rules[0].granted == {"policy": "company", "rule": "Developers and testers may label issues.", "text": "Developers and testers may label issues.", "roles": ["developer", "tester"]}
	d.rules[0].remember == []
	d.reason == "the operation \"label\" of the tool \"w_tool\" is allowed by the company security policy, which says: \"Developers and testers may label issues.\""
	mine := decided(with_policies(two_agents(describing("allow", "block")), [], [agent_grants_developers_close]), by(ops_call("w_tool", ["close"]), [alice]))
	mine.verdict == "allow"
	mine.rules[0].granted.policy == "agent"
	mine.reason == "the operation \"close\" of the tool \"w_tool\" is allowed by this Agent's policy, which says: \"Developers may close issues.\""
}

test_a_description_block_without_a_grant_keeps_its_reason if {
	d := decided(with_policies(two_agents(describing("block", "block")), [company_grants_label], []), by(ops_call("w_tool", ["label"]), [carol]))
	d.verdict == "deny"
	d.rules[0].set_from.origin == "description"
}

test_an_agent_policy_restrict_is_quoted_as_the_agents_policy if {
	d := decided(with_policies(two_agents(describing("block", "block")), [company_grants_label], [agent_restricts_label]), by(ops_call("w_tool", ["label"]), [alice]))
	d.verdict == "deny"
	d.rules[0].source == "agent_policy"
	d.rules[0].agent_policy == {"rule": "Only testers label issues.", "text": "Only testers label issues.", "person": "alice", "roles": ["tester"]}
	not d.rules[0].company
	d.rules[0].operation == "label"
	d.rules[0].connection == "c1"
	d.reason == "the operation \"label\" of the tool \"w_tool\" is blocked by this Agent's policy, which says: \"Only testers label issues.\", and alice does not hold tester"
}

test_a_company_restrict_is_quoted_before_an_agent_policy_restrict if {
	both := agent_rule_of("restrict", "Only testers close here.", op_of("close"), ["tester"])
	d := decided(with_policies(allowing, [company_restricts_close], [both]), by(ops_call("w_tool", ["close"]), [alice]))
	d.rules[0].source == "company"
	d.rules[0].company.text == "Only testers close an issue."
}

test_a_grant_needs_every_person_to_hold_one_of_its_roles if {
	testers := granting(company_rule("Testers may label issues.", op_of("label"), [], ["tester"]))
	d := with_policies(two_agents(describing("block", "block")), [testers], [])
	verdict_of(d, by(ops_call("w_tool", ["label"]), [bob])) == "allow"
	verdict_of(d, by(ops_call("w_tool", ["label"]), [bob, alice])) == "deny"
	verdict_of(d, by(ops_call("w_tool", ["label"]), [alice, bob])) == "deny"
}

test_a_restrict_refuses_when_anyone_lacks_its_roles_even_under_a_grant if {
	d := with_policies(two_agents(describing("block", "block")), [company_grants_label], [agent_restricts_label])
	r := decided(d, by(ops_call("w_tool", ["label"]), [bob, alice]))
	r.verdict == "deny"
	r.rules[0].agent_policy.person == "alice"
}

test_nobody_gets_no_grant_and_every_restrict if {
	every people in [null, []] {
		opened := decided(with_policies(two_agents(describing("block", "block")), [company_grants_label], []), by(ops_call("w_tool", ["label"]), people))
		opened.verdict == "deny"
		opened.rules[0].set_from.origin == "description"
		refused := decided(with_policies(two_agents(describing("allow", "allow")), [company_grants_label], [agent_restricts_label]), by(ops_call("w_tool", ["label"]), people))
		refused.verdict == "deny"
		refused.rules[0].agent_policy.person == null
	}
}

# The owner's own rule of the operation, or of its tool, stands where it is
# stricter than the grant's allow; a rule from the description or a group's
# Default does not.
owner_stricter_cases := [
	{"origin": "user", "mode": "allow", "want": "allow"},
	{"origin": "user", "mode": "ask_always", "want": "ask"},
	{"origin": "user", "mode": "ask_once", "want": "ask"},
	{"origin": "user", "mode": "block", "want": "deny"},
	{"origin": "migrated", "mode": "block", "want": "deny"},
	{"origin": "description", "mode": "ask_always", "want": "allow"},
	{"origin": "description", "mode": "block", "want": "allow"},
]

owner_stricter_failures contains [scope, c, got] if {
	some scope in ["operation", "tool"]
	some c in owner_stricter_cases
	operation := {"operation": "label", "tool": null}[scope]
	own := object.union(row(null, "w_tool", operation, c.mode), {"origin": c.origin, "reason": "words", "updated_by": "ann"})
	d := with_policies(two_agents(array.concat(grant_rows("allow", "block"), [own])), [company_grants_label], [])
	got := verdict_of(d, by(ops_call("w_tool", ["label"]), [alice]))
	got != c.want
}

test_an_owners_stricter_rule_stands_over_a_grant if {
	print(owner_stricter_failures)
	count(owner_stricter_failures) == 0
}

test_an_owners_stricter_rule_keeps_its_reason if {
	own := object.union(row(null, "w_tool", "label", "block"), {"origin": "user", "reason": null, "updated_by": "ann"})
	d := decided(with_policies(two_agents(array.concat(grant_rows("allow", "allow"), [own])), [company_grants_label], []), by(ops_call("w_tool", ["label"]), [alice]))
	d.rules[0].set_from == {"origin": "user", "reason": null, "by": "ann"}
	not d.rules[0].granted
}

test_an_owners_tool_rule_stands_over_a_grant_on_the_unknown_operation if {
	whole := granting(company_rule("Developers may use w_tool.", [{"host": host, "tool": "w_tool", "operation": null}], [], ["developer"]))
	own := object.union(row(null, "w_tool", null, "ask_always"), {"origin": "user", "reason": null, "updated_by": "ann"})
	d := decided(with_policies(two_agents(array.concat(grant_rows("allow", "block"), [own])), [whole], []), by(ops_call("w_tool", ["unknown"]), [alice]))
	d.verdict == "ask"
	d.rules[0].mode == "ask_always"
}

test_a_grant_opens_a_groups_default_and_an_ask_without_remembering_it if {
	rules := [id_row("r-read", "read", null, "allow"), object.union(id_row("r-other", "other", null, "ask_once"), {"origin": "description"})]
	d := decided(with_policies(two_agents(rules), [company_grants_label], []), by(ops_call("w_tool", ["label"]), [alice]))
	d.verdict == "allow"
	d.rules[0].remember == []
	asked := decided(with_policies(two_agents(rules), [company_grants_label], []), by(ops_call("w_tool", ["label", "close"]), [alice]))
	asked.verdict == "ask"
	asked.rules[0].operation == "close"
	asked.rules[0].remember == ["r-other"]
}

test_a_grant_of_one_operation_opens_neither_another_nor_the_unknown_operation if {
	rules := array.concat(grant_rows("allow", "block"), [described_row("w_tool", "label", "block", "It never relabels issues.")])
	d := with_policies(two_agents(rules), [company_grants_label], [])
	verdict_of(d, by(ops_call("w_tool", ["close"]), [alice])) == "deny"
	verdict_of(d, by(ops_call("w_tool", ["unknown"]), [alice])) == "deny"
	verdict_of(d, by(ops_call("w_tool", ["label", "close"]), [alice])) == "deny"
}

test_a_grant_of_the_whole_tool_or_of_the_agent_opens_every_operation if {
	whole := granting(company_rule("Developers may write issues.", [{"host": host, "tool": "w_tool", "operation": null}], [], ["developer"]))
	agent := agent_rule_of("grant", "Developers may do anything here.", [], ["developer"])
	every rules in [[[whole], []], [[], [agent]]] {
		d := with_policies(two_agents(grant_rows("allow", "block")), rules[0], rules[1])
		every ops in [[], ["label"], ["unknown"], ["label", "close"]] {
			verdict_of(d, by(ops_call("w_tool", ops), [alice])) == "allow"
		}
	}
}

test_a_grant_opens_a_connections_tool_mode if {
	d := with_policies(
		object.union(one_connection("read-only", [], []), {"grants": {"agent-1": [{"connection": "c1", "rules": []}]}}),
		[company_grants_label], [],
	)
	verdict_of(d, by(ops_call("w_tool", ["label"]), [alice])) == "allow"
	verdict_of(d, by(ops_call("w_tool", ["label", "close"]), [alice])) == "deny"
	r := decided(d, by(ops_call("w_tool", ["label"]), [alice]))
	r.rules[0].granted.policy == "company"
}

test_a_company_grant_names_its_agents if {
	elsewhere := granting(company_rule("Developers may label on the workbench.", op_of("label"), ["agent-2"], ["developer"]))
	d := with_policies(two_agents(describing("block", "block")), [elsewhere], [])
	verdict_of(d, by(ops_call("w_tool", ["label"]), [alice])) == "deny"
	verdict_of(d, by(on_agent(ops_call("w_tool", ["label"]), "agent-2"), [alice])) == "allow"
}

test_an_agents_policy_covers_that_agent_alone if {
	d := with_policies(two_agents(describing("allow", "allow")), [], [agent_restricts_label])
	verdict_of(d, by(ops_call("w_tool", ["label"]), [alice])) == "deny"
	verdict_of(d, by(on_agent(ops_call("w_tool", ["label"]), "agent-2"), [alice])) == "allow"
}

test_policies_decide_only_agents_with_sentry_on if {
	off := object.union(object.remove(with_policies(two_agents(describing("block", "block")), [company_grants_label], [agent_restricts_label]), ["sentry_agents"]), {"sentry_agents": {}})
	verdict_of(off, by(ops_call("w_tool", ["label"]), [bob])) == "deny"
	verdict_of(object.union(off, {"grants": {"agent-1": [{"connection": "c1", "rules": describing("allow", "allow")}]}}), by(ops_call("w_tool", ["label"]), [alice])) == "allow"
}

# The gate's answer in the question decides whether the policies apply, over
# the pushed list, in both directions.
test_the_questions_sentry_answer_decides_over_the_pushed_list if {
	d := with_policies(two_agents(describing("allow", "allow")), [], [agent_restricts_label])
	unlisted := object.union(object.remove(d, ["sentry_agents"]), {"sentry_agents": {}})
	verdict_of(unlisted, object.union(by(ops_call("w_tool", ["label"]), [alice]), {"sentry": true})) == "deny"
	verdict_of(d, object.union(by(ops_call("w_tool", ["label"]), [alice]), {"sentry": false})) == "allow"
	verdict_of(d, by(ops_call("w_tool", ["label"]), [alice])) == "deny"
}

test_a_rule_with_no_kind_restricts if {
	d := decided(with_company(allowing, [close_rule]), as_people(ops_call("w_tool", ["close"]), [alice]))
	d.verdict == "deny"
	d.rules[0].source == "company"
}

# A rule from the description on one operation, beside the rule a person set
# for the whole tool. A grant opens only what the description gave: the
# person's rule of the tool still stands for that operation, as it does for
# the unknown operation, a call of no operation and a call of several.
person_tool_row(mode) := object.union(row(null, "w_tool", null, mode), {"origin": "user", "reason": null, "updated_by": "ann"})

company_grants_w_tool := granting(company_rule("Developers may use w_tool.", op_of(null), [], ["developer"]))

person_tool_cases := [
	{"tool": "block", "label": "ask_once", "want": "deny"},
	{"tool": "block", "label": "ask_always", "want": "deny"},
	{"tool": "ask_always", "label": "block", "want": "ask"},
	{"tool": "ask_once", "label": "block", "want": "ask"},
]

person_tool_failures contains [c, ops, got] if {
	some c in person_tool_cases
	rules := array.concat(grant_rows("allow", "allow"), [
		person_tool_row(c.tool),
		described_row("w_tool", "label", c.label, "words"),
	])
	d := with_policies(two_agents(rules), [company_grants_w_tool], [])
	some ops in [["label"], ["unknown"], [], ["label", "close"]]
	got := verdict_of(d, by(ops_call("w_tool", ops), [alice]))
	got != c.want
}

test_a_persons_tool_rule_stands_over_a_grant_beside_a_description_rule_of_one_operation if {
	print(person_tool_failures)
	count(person_tool_failures) == 0
}

test_a_persons_tool_rule_that_stands_over_a_grant_is_named if {
	rules := array.concat(grant_rows("allow", "allow"), [
		person_tool_row("block"),
		described_row("w_tool", "label", "ask_once", "It labels issues after asking."),
	])
	d := decided(with_policies(two_agents(rules), [company_grants_w_tool], []), by(ops_call("w_tool", ["label"]), [alice]))
	d.verdict == "deny"
	d.rules[0].scope == "tool"
	d.rules[0].set_from == {"origin": "user", "reason": null, "by": "ann"}
	not d.rules[0].granted
	without := decided(with_policies(two_agents(rules), [], []), by(ops_call("w_tool", ["label"]), [alice]))
	without.verdict == "deny"
	without.rules[0].set_from.origin == "user"
}

# A row from the description never decides looser than the rule a person set
# for the nearest wider scope: the tool's own rule for a row of one operation,
# else the rule of the tool's group. Such a row is not read, so the call
# follows the person's rule; one that is as strict or stricter decides as
# before.
person_group_rows(read, other) := [object.union(r, {"origin": "user", "reason": null, "updated_by": "ann"}) | some r in grant_rows(read, other)]

description_group_rows(read, other) := [object.union(r, {"origin": "description", "reason": "words", "updated_by": "sentry"}) | some r in grant_rows(read, other)]

looser_description_cases := [
	{
		"name": "an operation allowed under a blocked tool",
		"rows": array.concat(person_group_rows("allow", "allow"), [person_tool_row("block"), described_row("w_tool", "label", "allow", "words")]),
		"tool": "w_tool", "ops": ["label"], "want": "deny",
	},
	{
		"name": "an operation asked under a blocked tool",
		"rows": array.concat(person_group_rows("allow", "allow"), [person_tool_row("block"), described_row("w_tool", "label", "ask_once", "words")]),
		"tool": "w_tool", "ops": ["label"], "want": "deny",
	},
	{
		"name": "an operation allowed under a tool that asks",
		"rows": array.concat(person_group_rows("allow", "allow"), [person_tool_row("ask_always"), described_row("w_tool", "label", "allow", "words")]),
		"tool": "w_tool", "ops": ["label"], "want": "ask",
	},
	{
		"name": "a call of no operation of that tool",
		"rows": array.concat(person_group_rows("allow", "allow"), [person_tool_row("block"), described_row("w_tool", "label", "allow", "words")]),
		"tool": "w_tool", "ops": [], "want": "deny",
	},
	{
		"name": "a tool allowed where every other tool is blocked",
		"rows": array.concat(person_group_rows("allow", "block"), [described_row("w_tool", null, "allow", "words")]),
		"tool": "w_tool", "ops": [], "want": "deny",
	},
	{
		"name": "an operation allowed where every other tool is blocked",
		"rows": array.concat(person_group_rows("allow", "block"), [described_row("w_tool", "label", "allow", "words")]),
		"tool": "w_tool", "ops": ["label"], "want": "deny",
	},
	{
		"name": "an operation and its tool, both from the description, where every other tool is blocked",
		"rows": array.concat(person_group_rows("allow", "block"), [described_row("w_tool", null, "ask_once", "words"), described_row("w_tool", "label", "allow", "words")]),
		"tool": "w_tool", "ops": ["label"], "want": "deny",
	},
	{
		"name": "a read tool allowed where the read tools ask",
		"rows": array.concat(person_group_rows("ask_always", "allow"), [described_row("r_tool", null, "allow", "words")]),
		"tool": "r_tool", "ops": [], "want": "ask",
	},
	{
		"name": "an operation under a tool a person allowed, where every other tool is blocked",
		"rows": array.concat(person_group_rows("allow", "block"), [person_tool_row("allow"), described_row("w_tool", "label", "allow", "words")]),
		"tool": "w_tool", "ops": ["label"], "want": "allow",
	},
	{
		"name": "a stricter operation under a tool a person allowed",
		"rows": array.concat(person_group_rows("allow", "allow"), [person_tool_row("allow"), described_row("w_tool", "label", "block", "words")]),
		"tool": "w_tool", "ops": ["label"], "want": "deny",
	},
	{
		"name": "a tool allowed where the description blocks every other tool",
		"rows": array.concat(description_group_rows("allow", "block"), [described_row("w_tool", null, "allow", "words")]),
		"tool": "w_tool", "ops": [], "want": "allow",
	},
]

looser_description_failures contains [c.name, got] if {
	some c in looser_description_cases
	got := verdict_of(two_agents(c.rows), ops_call(c.tool, c.ops))
	got != c.want
}

test_a_description_rule_never_decides_looser_than_a_persons_wider_rule if {
	print(looser_description_failures)
	count(looser_description_failures) == 0
}

test_a_looser_description_rule_leaves_the_persons_rule_as_the_source if {
	rules := array.concat(person_group_rows("allow", "allow"), [person_tool_row("block"), described_row("w_tool", "label", "allow", "It labels issues.")])
	d := decided(two_agents(rules), ops_call("w_tool", ["label"]))
	d.verdict == "deny"
	d.rules[0].scope == "tool"
	d.rules[0].set_from == {"origin": "user", "reason": null, "by": "ann"}
	granted := decided(with_policies(two_agents(rules), [company_grants_w_tool], []), by(ops_call("w_tool", ["label"]), [alice]))
	granted.verdict == "deny"
	not granted.rules[0].granted
}

# An Ask once rule from the description under a person's Ask always: it asks,
# and its remembered allow does not open the call.
test_a_remembered_allow_of_a_description_rule_does_not_open_a_persons_ask if {
	asks := object.union(op_row("r-label", "w_tool", "label", "ask_once"), {"origin": "description", "reason": "words"})
	allowed := object.union(answered_op_row("r-label", "w_tool", "label", "ask_once", "allow"), {"origin": "description", "reason": "words"})
	base := array.concat(person_group_rows("allow", "allow"), [person_tool_row("ask_always")])
	verdict_of(two_agents(array.concat(base, [asks])), ops_call("w_tool", ["label"])) == "ask"
	d := decided(two_agents(array.concat(base, [allowed])), ops_call("w_tool", ["label"]))
	d.verdict == "ask"
	d.rules[0].mode == "ask_always"
}

# A grant of a policy still opens the rule a person set for a group, with or
# without a looser row from the description under it.
test_a_grant_opens_a_persons_group_rule_under_a_looser_description_rule if {
	every extra in [[], [described_row("w_tool", "label", "allow", "words")]] {
		d := with_policies(two_agents(array.concat(person_group_rows("allow", "block"), extra)), [company_grants_label], [])
		verdict_of(d, by(ops_call("w_tool", ["label"]), [alice])) == "allow"
		verdict_of(d, by(ops_call("w_tool", ["label"]), [carol])) == "deny"
	}
}
