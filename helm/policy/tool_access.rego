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
# A row is {tool_group, tool, operation, mode}, as tool_rules stores it. The
# input is {agent, connection, host, tool, operations, people}; operations and
# people are not read yet. The decision is {verdict, reason, rules, version}:
# rules are the rules that gave the verdict, the deciding one first.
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
	group := group_of(c)
}

group_of(c) := "read" if is_read_tool(c)

else := "other"

group_verdict(rows, group) := verdict_of_mode[r.mode] if {
	some r in rows
	r.tool_group == group
}

has_groups(rows) if {
	group_verdict(rows, "read")
	group_verdict(rows, "other")
}

operation_verdicts(rows) := [verdict_of_mode[r.mode] |
	some r in rows
	r.tool == input.tool
	r.operation != null
]

# A grant's rule of the tool before its operations: the tool's own rule, else,
# for a tool with rules per operation, the stricter of the two group rules,
# else the rule of the tool's group.
grant_base(rows, c) := {"verdict": verdict_of_mode[r.mode], "scope": "tool", "mode": r.mode} if {
	some r in rows
	r.tool == input.tool
	r.operation == null
} else := {"verdict": strictest([group_verdict(rows, "read"), group_verdict(rows, "other")]), "scope": "operations", "mode": null} if {
	count(operation_verdicts(rows)) > 0
} else := {"verdict": group_verdict(rows, g), "scope": g, "mode": r.mode} if {
	g := group_of(c)
	some r in rows
	r.tool_group == g
}

# Rows without both group rules are not a tool access the api-server writes,
# so they block every tool rather than let one through.
grant_rule(rows, _) := {"verdict": "deny", "scope": "unreadable", "mode": null} if {
	not has_groups(rows)
}

grant_rule(rows, c) := object.union(base, {"verdict": strictest(array.concat([base.verdict], operation_verdicts(rows)))}) if {
	has_groups(rows)
	base := grant_base(rows, c)
}

subject_rule(c) := object.union(grant_rule(rows, c), {"source": "grant"}) if {
	rows := grant_rows(c)
	count(rows) > 0
}

subject_rule(c) := mode_rule(c) if {
	count(grant_rows(c)) == 0
}

reason_of(rule) := sprintf("the tool %q is %s by %s", [input.tool, said[rule.verdict], whose[rule.source][rule.scope]]) if {
	said := {"allow": "allowed", "ask": "asked for", "deny": "blocked"}
	whose := {
		"grant": {
			"tool": "the Agent's rule for this tool",
			"operations": "the Agent's rules for the operations of this tool",
			"read": "the Agent's rule for the read tools",
			"other": "the Agent's rule for every other tool",
			"unreadable": "the Agent's tool rules, which lack a group rule",
		},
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

decision := {
	"verdict": "deny",
	"reason": "the policy's data holds no grant of this Agent that limits this request",
	"rules": [],
	"version": tool_access.version,
} if stale

decision := {
	"verdict": verdict,
	"reason": deciding[0].reason,
	"rules": deciding,
	"version": tool_access.version,
} if not stale
