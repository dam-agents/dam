# The tool-access decision of the egress gate, for one request of one Agent.
# It reads nothing but its input: the Agent's grants, each as the database
# stores it, and the request, with the tool calls and methods of its body (of a
# large one once it asks). The api-server compiles the policy to WebAssembly and
# runs it in its own process.
# src/modules/approvals/domain/tool-access-policy.ts describes every field of
# the input (ToolAccessQuestion) and of the decision (ToolAccessDecision).
package platform.tool_access

import rego.v1

grants := input.agent.grants
request := input.request

bodiless_methods := {"GET", "HEAD", "OPTIONS", "DELETE"}
no_chain_methods := {"CONNECT", "*"}

# The JSON-RPC methods a channel-limited grant sends, besides notifications.
channel_methods := {"initialize", "ping", "tools/list", "tools/call"}

stored_rules := {"allow", "ask", "block"}

access_of_mode := {
	"read-only": {"read": "allow", "write": "block", "overrides": {}},
	"needs-approval": {"read": "allow", "write": "ask", "overrides": {}},
	"allow-all": {"read": "allow", "write": "allow", "overrides": {}},
}

first(list) := list[0]

# --- The rule of one grant ---------------------------------------------------

mode(g) := m if {
	m := g.connection.toolAccess.mode
} else := m if {
	m := g.template.defaultToolMode
	m != null
} else := "allow-all"

access(g) := g.toolAccess if {
	g.toolAccess != null
} else := access_of_mode[mode(g)]

read_tools(g) := g.template.toolAccess.readTools if {
	g.template.toolAccess != null
} else := [t.name | some t in g.connection.toolAccess.tools; t.readOnly]

# Every rule a tool access can give, those for some calls of a tool included.
rules(a) := (({a.read, a.write} | {r | some r in a.overrides; is_string(r)}) | {entry.rule | some entry in a.overrides}) | {given.rule | some entry in a.overrides; some given in entry.when}

# On a Restricted Agent every grant limits, since its write tools ask at least.
limits(g) if g.channels != null
limits(_) if input.agent.restricted
limits(g) if rules(access(g)) != {"allow"}

blocks_any(g) if "block" in rules(access(g))

# --- Which grants decide a request on a host ---------------------------------

server(g) := g.hosts.mcp if {
	input.agent.restricted
} else := g.hosts.server

# A grant limits requests on its MCP server and, with a channel limit, on the
# MCP server its Template names; a channel-limited grant that nothing places
# limits every host.
placed_on(g, host) if server(g) == host

placed_on(g, host) if {
	g.channels != null
	g.hosts.template == host
}

placed_on(g, _) if {
	g.channels != null
	server(g) == null
	g.hosts.template == null
}

placed_somewhere(g) if server(g) != null
placed_somewhere(g) if g.channels != null

on_host(host) := [g | some g in grants; placed_on(g, host)]

# A request that names one of the grants on the host is decided by that grant
# and every channel-limited grant there, so a second Connection cannot lift a
# limit; any other request by every grant on the host.
subjects_on(host) := array.concat([named], [g |
	some g in on_host(host)
	g.channels != null
	g.connection.id != request.connection
]) if {
	named := first([g | some g in on_host(host); g.connection.id == request.connection])
} else := on_host(host)

limiting_on(host) := [g | some g in subjects_on(host); limits(g)]

# The grant a refusal about the whole request names: a channel-limited grant
# that blocks, then any channel-limited grant, then a grant that blocks, then
# the first.
shown(list) := g if {
	g := first([g | some g in list; g.channels != null; blocks_any(g)])
} else := g if {
	g := first([g | some g in list; g.channels != null])
} else := g if {
	g := first([g | some g in list; blocks_any(g)])
} else := first(list)

hosts := [request.tlsHost, request.host] if {
	request.tlsHost != null
	request.tlsHost != request.host
} else := [request.host]

host := first([h | some h in hosts; count(limiting_on(h)) > 0])

limit := shown(limiting_on(host))

# A grant that limits tool calls on some host, for a request whose real host
# the gateway did not say.
limiting_anywhere := shown([g | some g in grants; placed_somewhere(g); limits(g)])

# The grants that decide each call.
subjects := subjects_on(host)

# --- The rule of each call ---------------------------------------------------

calls := request.body.calls

# The rule a grant's tool access gives a tool: its own, as a word alone or in an
# entry, else its group's.
tool_rule(g, tool) := r if {
	r := access(g).overrides[tool]
	is_string(r)
} else := r if {
	r := access(g).overrides[tool].rule
} else := access(g).read if {
	tool in read_tools(g)
} else := access(g).write

# The rule it gives one call: the strictest of the tool's argument rules that
# match the call, else the tool's, in the reading of the call's names that gives
# the strictest. A call with two names that one reading cannot tell apart, where
# a rule reads that name, is blocked, since no one can say which a server reads.
# So is a call whose arguments are not under the key "arguments" spelled exactly:
# the gate reads that key in any letter case, and a server may see no arguments.
stored_rule(g, call) := tool_rule(g, call.tool) if {
	count(argument_rules(g, call.tool)) == 0
} else := "block" if {
	call.argumentsKey != "arguments"
} else := read_rule(g, call, "exact", []) if {
	not near_miss(g, call)
} else := near_miss_rule(g, call, candidates(g, call))

near_miss_rule(g, call, near) := "block" if {
	ambiguous(near)
} else := strictest({read_rule(g, call, reading, near) | some reading in readings}, "block")

read_rule(g, call, reading, near) := strictest({rule.rule | some rule in matching(g, call, reading, near)}, tool_rule(g, call.tool))

# The strictest of these rules, or the one given for none.
strictest(outcomes, otherwise) := "block" if {
	"block" in outcomes
} else := "ask" if {
	"ask" in outcomes
} else := "allow" if {
	"allow" in outcomes
} else := otherwise

channel_read(g, call) if {
	argument := g.template.toolAccess.channelReads[call.tool]
	call.arguments[argument] in g.channels
}

# A channel-limited grant gives a call its own rule only when the call reads
# one of the limit's channels by id; it blocks every other call.
call_rule(g, call) := "channel-block" if {
	g.channels != null
	not channel_read(g, call)
} else := for_agent(g, call.tool, stored_rule(g, call))

# On a Restricted Agent a tool that is not a read tool asks where a rule would
# allow it.
for_agent(g, tool, rule) := "ask" if {
	input.agent.restricted
	not tool in read_tools(g)
	rule == "allow"
} else := rule

# The rules, strictest first. "channel-block" is the block a channel limit
# gives. No grant stores it.
strictest_first := [{"block", "channel-block"}, {"ask"}, {"allow"}]

# The strictest rule of the grants that decide, with the grant that gave it: of
# two equally strict, the first. A call that names no tool has no rule.
verdict(call) := {"rule": "unnamed"} if {
	call.tool == null
} else := first([{"rule": rule, "grant": g} |
	some tier in strictest_first
	some [rule, g] in given
	rule in tier
]) if {
	given := [[call_rule(g, call), g] | some g in subjects]
}

verdicts := [verdict(call) | some call in calls]

with_verdict(rule) := [i | some i, given in verdicts; given.rule == rule]

channel_blocked := with_verdict("channel-block")
blocked := with_verdict("block")
asked := with_verdict("ask")
allowed := with_verdict("allow")
unnamed := with_verdict("unnamed")

refused_methods := [i |
	some i, method in request.body.methods
	not channel_methods[method]
	not startswith(method, "notifications/")
]

# --- The argument rules of a tool --------------------------------------------

argument_rules(g, tool) := access(g).overrides[tool].when if {
	is_object(access(g).overrides[tool])
} else := []

# The ways a JSON reader matches a call's argument names to the names a tool
# takes: exactly; in any letter case, as Go's encoding/json does; and in any
# letter case ignoring dashes and underscores, as its v2 does for a field marked
# "case:ignore". A rule's names are plain ASCII, so these folds read them as Go
# does.
readings := ["exact", "case", "loose"]

name(key, "exact") := key

name(key, "case") := upper(lower(key))

name(key, "loose") := replace(replace(upper(lower(key)), "-", ""), "_", "")

# The names a grant's argument rules read for a tool, and the loose reading of them,
# made once a check for each grant, by its Connection, which an Agent holds once.
names_by_grant[id] := {tool: names |
	some tool, _ in access(g).overrides
	names := {expression.key |
		some rule in argument_rules(g, tool)
		some expression in rule.matchExpressions
	}
} if {
	some g in grants
	id := g.connection.id
}

folded_by_grant[id] := {tool: {name(key, "loose") | some key in names} | some tool, names in by_tool} if {
	some id, by_tool in names_by_grant
}

# The tools of a grant whose rules read two names that one reading takes for one.
colliding_by_grant[id] := {tool | some tool, names in by_tool; count(folded_by_grant[id][tool]) < count(names)} if {
	some id, by_tool in names_by_grant
}

rule_names(g, tool) := object.get(names_by_grant[g.connection.id], tool, set())

folded_names(g, tool) := object.get(folded_by_grant[g.connection.id], tool, set())

# Where every name of a call is either one a rule names, or one no reading takes
# for a name a rule names, every reading gives the same rule.
near_miss(g, call) if call.tool in colliding_by_grant[g.connection.id]

near_miss(g, call) if {
	names := names_by_grant[g.connection.id][call.tool]
	folded := folded_by_grant[g.connection.id][call.tool]
	some key, _ in call.arguments
	not key in names
	name(key, "loose") in folded
}

# The names of a call that some reading may take for one a rule of the grant reads.
candidates(g, call) := [key |
	folded := folded_names(g, call.tool)
	some key, _ in call.arguments
	name(key, "loose") in folded
]

# Two of them that the loose reading takes for one name.
ambiguous(near) if count({name(key, "loose") | some key in near}) < count(near)

# A call read another way keeps only the names that reading may take for one a
# rule reads.
read(call, "exact", _) := call.arguments

read(call, reading, near) := {name(key, reading): call.arguments[key] | some key in near} if reading != "exact"

# The argument rules of the call's tool that match the call, with its names read
# one way. They have the form and the meaning of the terms of a Kubernetes node
# affinity: every expression of a rule must hold, and any rule may match. The
# operators for lists have the names of Kyverno's. A rule says nothing about an
# argument it does not name.
matching(g, call, reading, near) := [rule |
	arguments := read(call, reading, near)
	some rule in argument_rules(g, call.tool)
	every expression in rule.matchExpressions {
		holds(expression, name(expression.key, reading), arguments)
	}
]

holds(expression, key, arguments) if {
	expression.operator == "In"
	listed(expression, key, arguments)
}

# Also for a call without the argument.
holds(expression, key, arguments) if {
	expression.operator == "NotIn"
	not listed(expression, key, arguments)
}

holds(expression, key, arguments) if {
	expression.operator == "Exists"
	exists(key, arguments)
}

holds(expression, key, arguments) if {
	expression.operator == "DoesNotExist"
	not exists(key, arguments)
}

holds(expression, key, arguments) if {
	expression.operator == "AnyIn"
	some item in items(arguments[key])
	item in expression.values
}

holds(expression, key, arguments) if {
	expression.operator == "AnyNotIn"
	some item in items(arguments[key])
	not item in expression.values
}

# Also for an empty list, and so does AllNotIn.
holds(expression, key, arguments) if {
	expression.operator == "AllIn"
	every item in items(arguments[key]) { item in expression.values }
}

holds(expression, key, arguments) if {
	expression.operator == "AllNotIn"
	every item in items(arguments[key]) { not item in expression.values }
}

# A value is compared exactly, and by type.
listed(expression, key, arguments) if arguments[key] in expression.values

# The items the operators for lists read. A single value counts as a list of one.
# A missing argument, a null and an object have none, so there no such operator
# holds.
items(value) := value if is_array(value)

items(value) := [value] if {
	not is_array(value)
	not is_object(value)
	value != null
}

exists(key, arguments) if _ = arguments[key]

# --- The decision ------------------------------------------------------------

# The expressions of the argument rule that gave a call its rule, when one did and
# the tool's own would have given another.
decided_by(g, call) := first([rule.matchExpressions |
	given := stored_rule(g, call)
	for_agent(g, call.tool, given) != for_agent(g, call.tool, tool_rule(g, call.tool))
	near := candidates(g, call)
	not ambiguous(near)
	some reading in readings
	some rule in matching(g, call, reading, near)
	rule.rule == given
])

# A call blocked for how it spells its arguments key, or for two names that read
# as one, where the tool's own rule does not block, says which, so the Agent can
# send it again. It names the rule's names, never what the call sent.
spelled(g, call) := {"kind": "arguments"} if {
	call.argumentsKey != "arguments"
} else := {"kind": "twice", "names": twice} if {
	near_miss(g, call)
	near := candidates(g, call)
	ambiguous(near)
	twice := sort([key |
		some key in rule_names(g, call.tool)
		count([sent | some sent in near; name(sent, "loose") == name(key, "loose")]) > 1
	])
}

naming_rule(decision, indexes) := object.union(decision, {"spelled": spelling}) if {
	decision.outcome == "refuse"
	g := giver(indexes)
	call := calls[first(indexes)]
	tool_rule(g, call.tool) != "block"
	spelling := spelled(g, call)
} else := object.union(decision, {"by": by}) if {
	by := decided_by(giver(indexes), calls[first(indexes)])
} else := decision

# The grant that gave the first of these calls its rule.
giver(indexes) := verdicts[first(indexes)].grant

addressed(g) if placed_on(g, host)
addressed(g) if host in g.hosts.injects

# The Connection an allow or an ask names: the one the request names, when the
# Agent holds it there, since its credential is the one the gateway adds, else
# that of the grant that gave the rule.
attributed(g) := request.connection if {
	some held in grants
	held.connection.id == request.connection
	addressed(held)
} else := g.connection.id

pass(connections) := {"outcome": "pass", "connections": connections}

refuse(refusal, connection, at, refused) := {
	"outcome": "refuse",
	"refusal": refusal,
	"connection": connection,
	"host": at,
	"refused": refused,
}

refuse_request(refusal, refused) := refuse(refusal, limit.connection.id, host, refused)

# A block names the grant that gave it.
refuse_calls(refusal, refused) := refuse(refusal, giver(refused).connection.id, host, refused)

answer := pass([]) if {
	request.method in bodiless_methods
} else := refuse("server-name-missing", limiting_anywhere.connection.id, request.host, []) if {
	not host
	request.tlsHost == null
	request.tls
	not request.method in no_chain_methods
	limiting_anywhere
} else := pass([]) if {
	not host
} else := refuse_request("method", []) if {
	request.method != "POST"
} else := {"outcome": "read-body"} if {
	not request.body
} else := refuse_request(concat("-", ["body", request.body.kind]), []) if {
	request.body.kind != "mcp"
} else := refuse_request("channel-method", refused_methods) if {
	limit.channels != null
	count(refused_methods) > 0
} else := pass([]) if {
	count(calls) == 0
} else := refuse_calls("channel-call", channel_blocked) if {
	count(channel_blocked) > 0
} else := naming_rule(refuse_calls("blocked", blocked), blocked) if {
	count(blocked) > 0
} else := refuse_request("unnamed", []) if {
	count(unnamed) > 0
} else := pass([attributed(limit)]) if {
	count(allowed) == count(calls)
} else := refuse("ask-batch", attributed(giver(asked)), host, []) if {
	request.body.batch
} else := naming_rule(
	{
		"outcome": "hold",
		"connection": attributed(giver(asked)),
		"host": host,
		"call": first(asked),
	},
	asked,
)

# A grant or a body the policy cannot read gives no decision, and the api-server
# refuses the request.
decision := answer if {
	every g in grants {
		readable(g)
	}
	readable_body
}

readable_body if object.get(request, "body", {"kind": "not-asked"}).kind != "mcp"

readable_body if {
	is_array(calls)
	is_array(request.body.methods)
	every call in calls {
		is_string(unless_null(call.tool, ""))
		is_object(call.arguments)
		is_string(object.get(call, "argumentsKey", ""))
	}
}

# A field that may be null is checked as the readable value `unless_null` puts
# in its place. A field that is missing is never readable, but for channelReads.
readable(g) if {
	strings([g.connection.id, g.connection.name, g.connection.templateId])
	is_string(unless_null(g.hosts.server, ""))
	is_string(unless_null(g.hosts.mcp, ""))
	is_string(unless_null(g.hosts.template, ""))
	strings(g.hosts.injects)
	strings(unless_null(g.channels, []))

	stored := unless_null(g.connection.toolAccess, {"mode": "allow-all", "tools": null})
	access_of_mode[stored.mode]
	tools := unless_null(stored.tools, [])
	is_array(tools)
	every tool in tools {
		is_string(tool.name)
		is_boolean(tool.readOnly)
	}

	own := unless_null(g.toolAccess, access_of_mode["allow-all"])
	is_object(own.overrides)
	every entry in own.overrides { readable_entry(entry) }
	count(rules(own) - stored_rules) == 0

	template := unless_null(g.template, {"defaultToolMode": null, "toolAccess": null})
	access_of_mode[unless_null(template.defaultToolMode, "allow-all")]
	lists := unless_null(template.toolAccess, {"readTools": []})
	strings(lists.readTools)
	channel_reads := unless_null(object.get(lists, "channelReads", null), {})
	is_object(channel_reads)
	strings([argument | some argument in channel_reads])
}

readable_entry(entry) if is_string(entry)

readable_entry(entry) if {
	count(object.keys(entry) - {"rule", "when"}) == 0
	is_array(object.get(entry, "when", []))
	every rule in object.get(entry, "when", []) {
		object.keys(rule) == {"rule", "matchExpressions"}
		is_array(rule.matchExpressions)
		count(rule.matchExpressions) > 0
		every expression in rule.matchExpressions { readable_expression(expression) }
	}
}

readable_expression(expression) if {
	expression.operator in {"In", "NotIn", "AnyIn", "AllIn", "AnyNotIn", "AllNotIn"}
	object.keys(expression) == {"key", "operator", "values"}
	is_string(expression.key)
	is_array(expression.values)
	count(expression.values) > 0
}

readable_expression(expression) if {
	expression.operator in {"Exists", "DoesNotExist"}
	object.keys(expression) == {"key", "operator"}
	is_string(expression.key)
}

unless_null(value, instead) := instead if {
	value == null
} else := value

strings(list) if {
	is_array(list)
	every item in list {
		is_string(item)
	}
}
