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

rules(a) := {a.read, a.write} | {r | some r in a.overrides}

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

# The rule a grant's tool access gives a tool.
stored_rule(g, tool) := r if {
	r := access(g).overrides[tool]
} else := access(g).read if {
	tool in read_tools(g)
} else := access(g).write

channel_read(g, call) if {
	argument := g.template.toolAccess.channelReads[call.tool]
	call.arguments[argument] in g.channels
}

# A channel-limited grant gives a call its own rule only when the call reads
# one of the limit's channels by id; it blocks every other call. On a Restricted
# Agent a tool that is not a read tool asks where its rule would allow it.
call_rule(g, call) := "channel-block" if {
	g.channels != null
	not channel_read(g, call)
} else := "ask" if {
	input.agent.restricted
	not call.tool in read_tools(g)
	stored_rule(g, call.tool) == "allow"
} else := stored_rule(g, call.tool)

# The rules, strictest first. "channel-block" is the block a channel limit
# gives. No grant stores it.
strictest_first := [{"block", "channel-block"}, {"ask"}, {"allow"}]

# The strictest rule of the grants that decide, with the grant that gave it: of
# two equally strict, the first. A call that names no tool has no rule.
verdict(call) := {"rule": "unnamed"} if {
	call.tool == null
} else := first([{"rule": rule, "grant": g} |
	some tier in strictest_first
	some g in subjects
	rule := call_rule(g, call)
	rule in tier
])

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

# --- The decision ------------------------------------------------------------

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
} else := refuse_calls("blocked", blocked) if {
	count(blocked) > 0
} else := refuse_request("unnamed", []) if {
	count(unnamed) > 0
} else := pass([attributed(limit)]) if {
	count(allowed) == count(calls)
} else := refuse("ask-batch", attributed(giver(asked)), host, []) if {
	request.body.batch
} else := {
	"outcome": "hold",
	"connection": attributed(giver(asked)),
	"host": host,
	"call": first(asked),
}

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
	count(rules(own) - stored_rules) == 0

	template := unless_null(g.template, {"defaultToolMode": null, "toolAccess": null})
	access_of_mode[unless_null(template.defaultToolMode, "allow-all")]
	lists := unless_null(template.toolAccess, {"readTools": []})
	strings(lists.readTools)
	channel_reads := unless_null(object.get(lists, "channelReads", null), {})
	is_object(channel_reads)
	strings([argument | some argument in channel_reads])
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
