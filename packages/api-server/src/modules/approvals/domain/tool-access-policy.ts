import type {
  ArgumentExpression,
  ConnectionToolAccessRecord,
  GrantToolAccess,
  ToolMode,
} from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: one grant of the Agent as the tool-access policy reads it, its rows as the Connections store gave them: the Connection with its stored tool mode and tool list, the grant's own tool access and channel limit, the Template's default mode and tool lists, and the hosts read from the Connection's URLs, since the policy cannot parse a URL. `server` is the MCP host whose requests the gateway reads, `mcp` the MCP host whatever the auth, `template` the MCP host the Template names, and `injects` the hosts the Connection adds its credential on. These are the field names the policy reads. */
export interface ToolAccessGrant {
  readonly connection: {
    readonly id: string;
    readonly name: string;
    readonly templateId: string;
    readonly toolAccess: ConnectionToolAccessRecord | null;
  };
  readonly toolAccess: GrantToolAccess | null;
  readonly channels: readonly string[] | null;
  readonly template: {
    readonly defaultToolMode: ToolMode | null;
    readonly toolAccess: {
      readonly readTools: readonly string[];
      readonly channelReads?: Readonly<Record<string, string>>;
    } | null;
  } | null;
  readonly hosts: {
    readonly server: string | null;
    readonly mcp: string | null;
    readonly template: string | null;
    readonly injects: readonly string[];
  };
}

export interface ToolAccessAgent {
  readonly restricted: boolean;
  readonly grants: readonly ToolAccessGrant[];
}

/* UNIT_BOUNDARY_DESCRIPTION: one `tools/call` of a request body: the tool it names, or null when it names none, and its arguments, an object among them, or in a list, without its content. A call that sends none, or null, has an empty object. `argumentsKey` is the key the call sent them under, as spelled, since a server may read only `arguments`. */
export interface ToolAccessCall {
  readonly tool: string | null;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly argumentsKey?: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: what the gate read of a request body. `mcp` is a body read as JSON-RPC messages, of which the policy is sent what its rules read: every tool call, and each method the messages name, once. `not-sent` is a body the gateway did not send with the check while the request declares one, or a check that carried no HTTP request; `missing` a body it did not send while the request declares none, since an HTTP/2 request can carry one without a length header; `unreadable` a body sent in part, or one that is not one strict JSON document whose tool calls have an object as their arguments. */
export type ToolAccessBody =
  | {
      readonly kind: "mcp";
      readonly batch: boolean;
      readonly calls: readonly ToolAccessCall[];
      readonly methods: readonly string[];
    }
  | { readonly kind: "not-sent" | "missing" | "unreadable" };

/* UNIT_BOUNDARY_DESCRIPTION: the question the tool-access policy answers for one request: the Agent and its grants as one read saw them, and the request: its Host, the TLS server name the gateway sent or null, whether it came over TLS, its HTTP method, the Connection the gateway's address step names, which the Agent holds, or null, and its body (a large one once asked for). */
export interface ToolAccessQuestion {
  readonly agent: ToolAccessAgent;
  readonly request: {
    readonly host: string;
    readonly tlsHost: string | null;
    readonly tls: boolean;
    readonly method: string;
    readonly connection: string | null;
    readonly body?: ToolAccessBody;
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the policy's decision on one request. A pass names the Connections its tool calls go to. `read-body` asks for the question again with the body, which only a POST that a grant limits needs. A hold names the call that asks and the Connection it is filed for. A refusal says which refusal, the Connection it names, the host it was found on, and what it refused: places in the body's `methods` for `channel-method`, else in its `calls`. `by` is the expressions of the argument rule that gave the first refused or the held call its rule, when one did. `spelled` says that the first refused call was blocked for how it is spelled, before its rules are read: its arguments under a key other than `arguments`, or names that read as one, with the names of the rule they read as. */
export type ToolAccessSpelling =
  | { readonly kind: "arguments" }
  | { readonly kind: "twice"; readonly names: readonly string[] };

export type ToolAccessDecision =
  | { readonly outcome: "pass"; readonly connections: readonly string[] }
  | { readonly outcome: "read-body" }
  | {
      readonly outcome: "hold";
      readonly connection: string;
      readonly host: string;
      readonly call: number;
      readonly by?: readonly ArgumentExpression[] | undefined;
    }
  | {
      readonly outcome: "refuse";
      readonly refusal:
        | "server-name-missing"
        | "method"
        | "body-not-sent"
        | "body-missing"
        | "body-unreadable"
        | "channel-method"
        | "channel-call"
        | "blocked"
        | "unnamed"
        | "ask-batch";
      readonly connection: string;
      readonly host: string;
      readonly refused: readonly number[];
      readonly by?: readonly ArgumentExpression[] | undefined;
      readonly spelled?: ToolAccessSpelling | undefined;
    };

/* UNIT_BOUNDARY_DESCRIPTION: whose request a question is: the owner, and the Agent of that owner that sent it. An evaluator can then keep one owner's questions from holding up another's, and one Agent's from holding up its owner's other Agents. */
export interface ToolAccessAsker {
  readonly owner: string;
  readonly agent: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool-access policy: a question in, a decision out. It rejects when it cannot decide, and the gate refuses the request, so the step fails closed. */
export interface ToolAccessPolicy {
  decide(
    question: ToolAccessQuestion,
    asker: ToolAccessAsker,
  ): Promise<ToolAccessDecision>;
}
