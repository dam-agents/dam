# The decision of the egress gate's tool-access step, for one MCP tool call of
# one Agent. The rules are data, pushed by the api-server to data.tool_access:
#
#   version      the data version the api-server labelled this copy with
#   connections  {<id>: {host, default_mode, read_tools, rules}} for every
#                granted Connection whose requests the gateway reads: its MCP
#                host, its Template's default tool mode (or null), its read
#                tools (the Template's own read list, else the tools the server
#                marks as reading), and the tool_rules rows of its tool mode
#   grants       {<agent>: [{connection, rules}, ...]}, every grant of each
#                Agent in the order the api-server read them, with the
#                tool_rules rows of the grant
#
# A row is {id, tool_group, tool, operation, mode, origin, reason,
# updated_by, answer}, as tool_rules stores it, where origin is description,
# user or migrated, reason the description's own words for a row from the
# description, and answer is the remembered answer of an ask_once row,
# {verdict, answered_by, answered_at}, or null. The input is {agent,
# connection, host, tool, operations, people}; people are read by the company
# security policy's rules, below.
# operations are what the call does, as the api-server read them from its
# arguments ("unknown" for a shape it does not know); none decides the call
# as the whole tool. Each operation is decided, and the strictest wins. The
# decision is {verdict, reason, rules, version}: rules are the rules that gave
# the verdict, the deciding one first, and a rule of one operation names it
# (operation). A grant's rule also carries remember, the ids of the ask_once
# rows without an answer that the call read, whose answer the gate writes when
# the call asks, and answer, the remembered answer the verdict follows, when
# it follows one. A grant's rule also carries set_from, where the row that
# gave its verdict came from: {origin, reason, by}. A rule that a grant of
# a policy opened carries granted, {policy, rule, text, roles}, where policy
# is company or agent; a refusal by a restrict of a policy carries company or
# agent_policy, {rule, text, person, roles}, below.
#
# people are the people the Agent acts for, [{username, roles}], each a
# Keycloak username with the realm roles of their sign-in, from the ACP
# relay's record of the open turns of the Session that made the call; null
# when nobody is behind the call (a scheduled run, a channel turn without a
# signed-in Sender, a call that names no Session).
package dam.tool_access

import rego.v1

tool_access := data.tool_access

verdict_of_mode := {
	"allow": "allow",
	"ask_always": "ask",
	"ask_once": "ask",
	"block": "deny",
}

strictness := {"allow": 0, "ask": 1, "deny": 2}

verdict_of_answer := {"allow": "allow", "deny": "deny"}

answer_of(r) := object.get(r, "answer", null)

# The gate marks the input of a Restricted Agent (restricted: true). Nobody
# may leave such an Agent an allowance that is remembered, so an ask_once row
# asks there on every call: its remembered allow is not followed, and no row
# is named to remember. A remembered deny opens nothing and still refuses.
restricted if object.get(input, "restricted", false) == true

unfollowed(r) if {
	restricted
	answer_of(r).verdict == "allow"
}

answered(r) if {
	r.mode == "ask_once"
	answer_of(r) != null
	not unfollowed(r)
}

unanswered(r) if {
	r.mode == "ask_once"
	answer_of(r) == null
	not restricted
}

# The verdict of one row of a grant: an ask_once row with a remembered answer
# follows the answer, any other row its mode.
row_verdict(r) := verdict_of_answer[answer_of(r).verdict] if answered(r)

else := verdict_of_mode[r.mode]

access_of_mode := {
	"allow-all": {"read": "allow", "other": "allow"},
	"read-only": {"read": "allow", "other": "deny"},
	"needs-approval": {"read": "allow", "other": "ask"},
}

mode_of_verdict := {
	"allow": "allow-all",
	"ask": "needs-approval",
	"deny": "read-only",
}

strictest(verdicts) := v if {
	top := max([strictness[x] | some x in verdicts])
	some v in verdicts
	strictness[v] == top
}

grants := object.get(tool_access.grants, input.agent, [])

held := [g.connection | some g in grants]

on_host := [id |
	some id in held
	tool_access.connections[id].host == input.host
]

named_on_host if {
	input.connection != null
	input.connection in on_host
}

# A request that names one of the Agent's Connections on the host gets that
# grant's rules alone; any other request gets the strictest of every grant on
# the host, since the gateway may add any of their credentials.
subjects := [input.connection] if named_on_host

else := on_host

grant_rows(c) := [r |
	some g in grants
	g.connection == c
	some r in g.rules
]

mode_rows(c) := tool_access.connections[c].rules

is_read_tool(c) if input.tool in tool_access.connections[c].read_tools

# The Connection's tool mode: the one its rows store (decided by the rule of
# every other tool), else its Template's default, else allow all.
mode_of(c) := {"mode": mode_of_verdict[verdict_of_mode[r.mode]], "source": "connection"} if {
	some r in mode_rows(c)
	r.tool_group == "other"
} else := {"mode": d, "source": "template"} if {
	d := tool_access.connections[c].default_mode
	d != null
} else := {"mode": "allow-all", "source": "default"}

mode_rule(c) := {
	"verdict": access_of_mode[m.mode][group],
	"source": m.source,
	"scope": group,
	"mode": m.mode,
} if {
	m := mode_of(c)
	group := mode_group_of(c)
}

group_of(c) := "read" if is_read_tool(c)

else := "other"

# The group whose rule a Connection's tool mode applies: an unknown operation
# takes the rule of every other tool, which no mode makes looser than the read
# tools' rule.
mode_group_of(c) := "other" if unknown_operation in operations

else := group_of(c)

group_verdict(rows, group) := row_verdict(r) if {
	some r in rows
	r.tool_group == group
}

has_groups(rows) if {
	group_verdict(rows, "read")
	group_verdict(rows, "other")
}

operation_rows(rows) := [r |
	some r in rows
	r.tool == input.tool
	r.operation != null
]

group_rows(rows, group) := [r |
	some r in rows
	r.tool_group == group
]

operation_verdicts(rows) := [row_verdict(r) | some r in operation_rows(rows)]

unknown_operation := "unknown"

operations := object.get(input, "operations", [])

# A grant's rule of the whole tool: the tool's own rule, else the rule of the
# tool's group. Each rule of a grant carries the rows it read (rows), so the
# decision can name the ask_once rows to remember and the answer it followed.
tool_rule(rows, c) := {"verdict": row_verdict(r), "scope": "tool", "mode": r.mode, "rows": [r]} if {
	some r in rows
	r.tool == input.tool
	r.operation == null
} else := {"verdict": row_verdict(r), "scope": g, "mode": r.mode, "rows": [r]} if {
	g := group_of(c)
	some r in rows
	r.tool_group == g
}

# A grant's rule of one operation of the call: the operation's own rule, else
# its tool's rule. The unknown operation has no rule of its own: it takes the
# stricter of its tool's rule and the rule of every other tool, as a tool the
# server adds later does.
operation_rule(rows, c, op) := object.union(rule, {"operation": op}) if {
	op != unknown_operation
	rule := own_operation_rule(rows, c, op)
}

operation_rule(rows, c, op) := object.union(rule, {"operation": op}) if {
	op == unknown_operation
	whole := tool_rule(rows, c)
	other := {"verdict": group_verdict(rows, "other"), "scope": "other", "mode": null, "rows": group_rows(rows, "other")}
	chosen := [r | some r in [other, whole]; r.verdict == strictest([other.verdict, whole.verdict])][0]
	rule := object.union(chosen, {"rows": array.concat(other.rows, whole.rows)})
}

own_operation_rule(rows, c, op) := {"verdict": row_verdict(r), "scope": "operation", "mode": r.mode, "rows": [r]} if {
	some r in rows
	r.tool == input.tool
	r.operation == op
} else := tool_rule(rows, c)

# A grant's rule of the tool before its operations, for a call of no
# operation: the tool's own rule, else,
# for a tool with rules per operation, the stricter of the two group rules,
# else the rule of the tool's group.
grant_base(rows, c) := {"verdict": row_verdict(r), "scope": "tool", "mode": r.mode, "rows": [r]} if {
	some r in rows
	r.tool == input.tool
	r.operation == null
} else := {"verdict": strictest([group_verdict(rows, "read"), group_verdict(rows, "other")]), "scope": "operations", "mode": null, "rows": array.concat(group_rows(rows, "read"), group_rows(rows, "other"))} if {
	count(operation_verdicts(rows)) > 0
} else := {"verdict": group_verdict(rows, g), "scope": g, "mode": r.mode, "rows": [r]} if {
	g := group_of(c)
	some r in rows
	r.tool_group == g
}

# A grant's rule as the decision gives it: without the rows it read, with
# remember (the unanswered ask_once rows the call read, each once) and, when
# its verdict follows a remembered answer of a row it read, that answer.
finished(rule, read) := with_set_from(with_answer(object.union(object.remove(rule, ["rows"]), {"remember": remember}), rule.rows), rule) if {
	remember := [id |
		some i, r in read
		unanswered(r)
		id := r.id
		not r.id in {x.id | some j, x in read; j < i}
	]
}

# Where the first row that gave a grant's rule its verdict came from. A row
# with no origin is a person's setting.
set_from_of(rule) := {
	"origin": object.get(r, "origin", "user"),
	"reason": object.get(r, "reason", null),
	"by": object.get(r, "updated_by", null),
} if {
	r := [x | some x in rule.rows; row_verdict(x) == rule.verdict][0]
}

with_set_from(finished_rule, rule) := object.union(finished_rule, {"set_from": s}) if {
	s := set_from_of(rule)
} else := finished_rule

# The description's own words, for a rule that came from it.
from_description(rule) := sprintf(", from the Agent's description: %q", [rule.set_from.reason]) if {
	rule.set_from.origin == "description"
	is_string(rule.set_from.reason)
} else := ""

with_answer(rule, read) := object.union(rule, {"answer": answers[0]}) if {
	answers := [answer_of(r) |
		some r in read
		answered(r)
		row_verdict(r) == rule.verdict
	]
	count(answers) > 0
} else := rule

# Rows without both group rules are not a tool access the api-server writes,
# so they block every tool rather than let one through.
grant_rule(rows, _) := {"verdict": "deny", "scope": "unreadable", "mode": null} if {
	not has_groups(rows)
}

grant_rule(rows, c) := finished(rule, rule.rows) if {
	has_groups(rows)
	count(operations) == 0
	base := grant_base(rows, c)
	whole := object.union(base, {
		"verdict": strictest(array.concat([base.verdict], operation_verdicts(rows))),
		"rows": array.concat(base.rows, operation_rows(rows)),
	})
	rule := policied(whole, rows, null)
}

grant_rule(rows, c) := finished(deciding_operation, read) if {
	has_groups(rows)
	count(operations) > 0
	ruled := [policied(operation_rule(rows, c, op), rows, op) | some op in operations]
	top := strictest([r.verdict | some r in ruled])
	deciding_operation := [r | some r in ruled; r.verdict == top][0]
	read := [r | some o in ruled; some r in o.rows]
}

# The rows of a grant that decide the call: every row but a row from the
# description, of the tool or of one of its operations, that is looser than
# what a person set for a wider scope. The api-server writes no such row; one
# is left where a person set the wider rule later, or where an Ask once row
# of the description remembers an allow. The call then follows the person's
# rule.
standing_rows(rows, c) := [r |
	some r in rows
	not outranked(rows, c, r)
]

outranked(rows, c, r) if {
	r.tool == input.tool
	object.get(r, "origin", "user") == "description"
	some wider in wider_owner_rows(rows, c, r)
	strictness[row_verdict(wider)] > strictness[row_verdict(r)]
}

# The rule a person set for the nearest wider scope of a row of the tool: for
# a row of one operation the tool's own row, else, as for the tool's own row,
# the row of the tool's group.
wider_owner_rows(rows, c, r) := tool_rows if {
	r.operation != null
	tool_rows := [w | some w in operation_own_rows(rows, null); owner_origin(w)]
	count(tool_rows) > 0
} else := [w |
	some w in group_rows(rows, group_of(c))
	owner_origin(w)
]

subject_rule(c) := object.union(grant_rule(standing_rows(rows, c), c), {"source": "grant"}) if {
	rows := grant_rows(c)
	count(rows) > 0
}

subject_rule(c) := mode_policied(mode_rule(c)) if {
	count(grant_rows(c)) == 0
}

subject_of(rule) := sprintf("an unknown operation of the tool %q", [input.tool]) if {
	rule.operation == unknown_operation
} else := sprintf("the operation %q of the tool %q", [rule.operation, input.tool]) if {
	rule.operation
} else := sprintf("the tool %q", [input.tool])

grant_whose := {
	"tool": "the Agent's rule for this tool",
	"operation": "the Agent's rule for this operation",
	"operations": "the Agent's rules for the operations of this tool",
	"read": "the Agent's rule for the read tools",
	"other": "the Agent's rule for every other tool",
	"unreadable": "the Agent's tool rules, which lack a group rule",
	"granted": "a grant of a policy",
}

reason_of(rule) := sprintf("%s is allowed by %s, which says: %q", [
	subject_of(rule),
	policy_name[rule.granted.policy],
	rule.granted.text,
]) if {
	rule.granted
} else := sprintf("%s is %s: it was %s before, by %s at %s, and %s remembers that answer", [
	subject_of(rule),
	said[rule.verdict],
	answered_as[rule.answer.verdict],
	rule.answer.answered_by,
	rule.answer.answered_at,
	grant_whose[rule.scope],
]) if {
	said := {"allow": "allowed", "deny": "blocked"}
	answered_as := {"allow": "allowed", "deny": "denied"}
	rule.answer
}

else := sprintf("%s is %s by %s%s", [subject_of(rule), said[rule.verdict], whose[rule.source][rule.scope], from_description(rule)]) if {
	said := {"allow": "allowed", "ask": "asked for", "deny": "blocked"}
	whose := {
		"grant": grant_whose,
		"connection": {
			"read": "the Connection's tool mode, which allows the read tools",
			"other": sprintf("the Connection's tool mode %s", [rule.mode]),
		},
		"template": {
			"read": "the Template's default tool mode, which allows the read tools",
			"other": sprintf("the Template's default tool mode %s", [rule.mode]),
		},
		"default": {
			"read": "the default tool mode, which allows every tool",
			"other": "the default tool mode, which allows every tool",
		},
	}
}

ruled := [object.union(r, {"connection": c, "reason": reason_of(r)}) |
	some c in subjects
	r := subject_rule(c)
]

verdict := strictest([r.verdict | some r in ruled])

deciding := [r |
	some r in ruled
	r.verdict == verdict
]

# Data that does not hold what the api-server read from the database: a
# Connection the request names that the Agent holds no grant of, no grant on
# the host at all, or a grant whose rule cannot be told. The gate asks only for a request that a grant limits, so
# such a copy is stale, and the call is refused.
stale if {
	input.connection != null
	not input.connection in held
}

stale if count(subjects) == 0

stale if count(ruled) != count(subjects)

tool_decision := {
	"verdict": "deny",
	"reason": "the policy's data holds no grant of this Agent that limits this request",
	"rules": [],
	"version": tool_access.version,
} if stale

tool_decision := {
	"verdict": verdict,
	"reason": deciding[0].reason,
	"rules": deciding,
	"version": tool_access.version,
} if not stale

# --- the company security policy and the agent policies ---------------------
#
# company        {version, rules}: the rules Sentry split from one version of
#                the company security policy, in its order. A rule is {id,
#                kind, text, operations, agents, roles}: operations [{host,
#                tool, operation}] (operation null for every operation of the
#                tool) and agents (by id) are what it covers, either empty for
#                every one, and roles the realm roles it names.
# agent_policies {<agent>: {version, rules}}: the rules Sentry split from one
#                version of each Agent's own policy, the same as a company
#                rule without agents: an agent policy covers its Agent alone.
# sentry_agents  {<agent>: true} for every Agent with Sentry on, the only
#                Agents the policies decide.
#
# A rule's kind is grant or restrict (restrict where it is missing). For each
# operation of the call, after the tool rules gave their base:
#
#   1. every grant, from either policy, that covers the operation opens it
#      (allow) when every person the Agent acts for holds one of its roles;
#      nobody at all (people null or empty) gets no grant;
#   2. the owner's own rule of the operation, or of its tool, where it is
#      stricter than allow, still stands: a grant never loosens a rule a
#      person set for the tool or the operation. It does loosen a group rule,
#      also one a person set to block, and a rule from the description;
#   3. every restrict, from either policy, that covers the call refuses it
#      when any person holds none of its roles, and nobody at all meets none.
#
# So a restrict always beats a grant. A tool rule's own deny keeps its reason;
# an allow or an ask that a restrict refuses is a deny with the restrict's
# reason, the company's first.

# The gate sends its one answer for the request as input.sentry, and that
# answer decides; the pushed sentry_agents decides only a question without one.
sentry_answered if is_boolean(input.sentry)

sentry_on if input.sentry == true

sentry_on if {
	not sentry_answered
	object.get(object.get(tool_access, "sentry_agents", {}), input.agent, false) == true
}

company_rules := object.get(object.get(tool_access, "company", {}), "rules", [])

agent_policy_rules := object.get(object.get(object.get(tool_access, "agent_policies", {}), input.agent, {}), "rules", [])

policy_name := {
	"company": "the company security policy",
	"agent": "this Agent's policy",
}

# Every policy rule that covers the Agent, the company's first, each with the
# policy it comes from; none for an Agent with Sentry off.
policy_rules := array.concat(
	[object.union(r, {"policy": "company"}) | some r in company_rules; agent_covered(r)],
	[object.union(r, {"policy": "agent"}) | some r in agent_policy_rules],
) if sentry_on

else := []

kind_of(rule) := object.get(rule, "kind", "restrict")

grant_rules := [r | some r in policy_rules; kind_of(r) == "grant"]

restrict_rules := [r | some r in policy_rules; kind_of(r) == "restrict"]

# The operations of the call a rule can name: each operation it does, or the
# whole tool (null) for a call of no operation.
call_operations := operations if count(operations) > 0

else := [null]

names_tool(o) if {
	lower(o.host) == lower(input.host)
	o.tool == input.tool
}

# A restrict's operation covers an operation of the call: the whole tool covers
# every one; one operation covers itself, and the unknown operation, which may
# be any of them.
op_covers(o, _) if {
	names_tool(o)
	o.operation == null
}

op_covers(o, op) if {
	names_tool(o)
	o.operation != null
	o.operation == op
}

op_covers(o, op) if {
	names_tool(o)
	o.operation != null
	op == unknown_operation
}

covered_operations(rule) := call_operations if count(rule.operations) == 0

else := [op |
	some op in call_operations
	some o in rule.operations
	op_covers(o, op)
]

# A grant covers an operation of the call it names exactly, or every
# operation where it names the whole tool or no operation at all; a grant of
# one operation never opens the unknown operation, which may be another one.
grant_covers(g, _) if count(g.operations) == 0

grant_covers(g, _) if {
	some o in g.operations
	names_tool(o)
	o.operation == null
}

grant_covers(g, op) if {
	some o in g.operations
	names_tool(o)
	o.operation != null
	o.operation == op
}

agent_covered(rule) if count(object.get(rule, "agents", [])) == 0

agent_covered(rule) if input.agent in rule.agents

people := input.people if is_array(input.people)

else := []

holds_one(person, roles) if {
	some role in roles
	role in person.roles
}

# A grant applies when every person behind the call holds one of its roles,
# and never when nobody is.
grant_met(g) if {
	count(people) > 0
	every p in people {
		holds_one(p, g.roles)
	}
}

opening_grants(op) := [g |
	some g in grant_rules
	grant_covers(g, op)
	grant_met(g)
]

owner_origin(r) if object.get(r, "origin", "user") in {"user", "migrated"}

operation_own_rows(rows, op) := [r |
	some r in rows
	r.tool == input.tool
	r.operation == op
]

# The rows a person set that decide an operation of the call for its owner:
# the operation's own row, where a person set one; else, the tool's own row,
# where a person set it, also beside a row of the operation that came from
# the description; for a call of no operation, the tool's own row and those
# of its operations that a person set.
owner_rows(rows, op) := own if {
	op != null
	op != unknown_operation
	own := [r | some r in operation_own_rows(rows, op); owner_origin(r)]
	count(own) > 0
} else := [r | some r in operation_own_rows(rows, null); owner_origin(r)] if {
	op != null
} else := [r |
	some r in rows
	r.tool == input.tool
	owner_origin(r)
]

# A grant's rule of one operation (or of the whole tool, op null) with the
# policies' grants applied: a grant that opens it lifts it to allow, unless a
# rule a person set for the operation or its tool is stricter, which then
# decides. A group rule never stands over a grant, also one a person set.
policied(rule, rows, op) := rule if {
	count(opening_grants(op)) == 0
} else := rule if {
	rule.verdict == "allow"
} else := opened(rule, rows, op, opening_grants(op)[0])

opened(rule, rows, op, g) := object.union(
	{
		"verdict": "allow",
		"scope": "granted",
		"mode": null,
		"rows": [],
		"granted": {"policy": g.policy, "rule": object.get(g, "id", null), "text": g.text, "roles": g.roles},
	},
	operation_of(op),
) if {
	strictest_owner(rows, op) == "allow"
} else := rule if {
	strictest_owner(rows, op) == rule.verdict
} else := object.union(
	{
		"verdict": row_verdict(r),
		"scope": row_scope(r),
		"mode": r.mode,
		"rows": [r],
	},
	operation_of(op),
) if {
	v := strictest_owner(rows, op)
	r := [x | some x in owner_rows(rows, op); row_verdict(x) == v][0]
}

strictest_owner(rows, op) := strictest(array.concat(["allow"], [row_verdict(r) | some r in owner_rows(rows, op)]))

row_scope(r) := "operation" if r.operation != null

else := "tool"

# A Connection's tool mode, with no grant rows, is opened by grants only when
# every operation of the call is.
mode_policied(rule) := rule if {
	rule.verdict == "allow"
} else := object.union(rule, {
	"verdict": "allow",
	"granted": {"policy": g.policy, "rule": object.get(g, "id", null), "text": g.text, "roles": g.roles},
}) if {
	every op in call_operations {
		count(opening_grants(op)) > 0
	}
	g := opening_grants(call_operations[0])[0]
} else := rule

restrict_denials := [denial |
	some rule in restrict_rules
	ops := covered_operations(rule)
	count(ops) > 0
	some person in unmet(rule)
	denial := restrict_denial(rule, ops[0], person)
]

# The people who do not meet a restrict: each person without one of its
# roles, or nobody at all (null) when no person is behind the call.
unmet(_) := [null] if count(people) == 0

unmet(rule) := [p.username |
	some p in people
	not holds_one(p, rule.roles)
] if count(people) > 0

policy_subject(op) := subject_of({}) if op == null

else := subject_of({"operation": op})

who_fails(_, null) := "nobody signed in is behind this call"

who_fails(rule, person) := sprintf("%s does not hold %s", [person, rule.roles[0]]) if {
	person != null
	count(rule.roles) == 1
}

who_fails(rule, person) := sprintf("%s holds none of %s", [person, concat(", ", rule.roles)]) if {
	person != null
	count(rule.roles) > 1
}

# A restrict's refusal names its policy: a company rule under `company`, as
# before agent policies, and an agent policy's under `agent_policy`.
refusal_key := {"company": "company", "agent": "agent_policy"}

restrict_denial(rule, op, person) := object.union_n([
	{
		"verdict": "deny",
		"source": refusal_key[rule.policy],
		"scope": refusal_key[rule.policy],
		"mode": null,
		"remember": [],
		"reason": sprintf("%s is blocked by %s, which says: %q, and %s", [policy_subject(op), policy_name[rule.policy], rule.text, who_fails(rule, person)]),
	},
	{refusal_key[rule.policy]: {"rule": object.get(rule, "id", null), "text": rule.text, "person": person, "roles": rule.roles}},
	operation_of(op),
])

operation_of(null) := {}

operation_of(op) := {"operation": op} if op != null

policy_decision := {
	"verdict": "deny",
	"reason": first.reason,
	"rules": [object.union(first, {"connection": tool_decision.rules[0].connection})],
	"version": tool_access.version,
} if {
	first := restrict_denials[0]
}

decision := tool_decision if stale

decision := tool_decision if {
	not stale
	tool_decision.verdict == "deny"
}

decision := tool_decision if {
	not stale
	tool_decision.verdict != "deny"
	count(restrict_denials) == 0
}

decision := policy_decision if {
	not stale
	tool_decision.verdict != "deny"
	count(restrict_denials) > 0
}
