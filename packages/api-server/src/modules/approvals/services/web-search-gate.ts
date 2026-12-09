import type { SensitiveDataKind } from "api-server-api";
import { match } from "ts-pattern";
import { createHash } from "node:crypto";
import { securityLog } from "../../../core/security-log.js";
import {
  modelEndpointOf,
  readWebSearchRequest,
  shownQuery,
} from "../domain/web-search-request.js";
import {
  bodyNotReadRefusal,
  fileBatchRefusal,
  providerSearchRefusal,
  refusedWebSearch,
  unreadableBodyRefusal,
  type WebSearchRefusal,
  type WebSearchRefusalReason,
} from "../domain/web-search-refusal.js";
import { decodedUtf8 } from "../domain/check-body.js";
import {
  type EgressIdentity,
  holdWebSearch,
  type ScheduledSessions,
  type WebSearchHoldDeps,
  type WebSearchHoldLog,
  type WebSearchRules,
} from "./web-search-hold.js";

export type { ScheduledSessions, WebSearchRules };

export interface WebSearchControl {
  isOn(agentId: string): Promise<boolean>;
}

// UNIT_BOUNDARY_DESCRIPTION: the body of a model call as the gateway handed it to the check. A gateway rendered with web search control sends the whole body; one that is not yet sends none, and `declared` then says whether the request has a body at all.
export type ModelCallBody =
  | { readonly sent: false; readonly declared: boolean }
  | {
      readonly sent: true;
      readonly partial: boolean;
      readonly bytes: Uint8Array;
    };

export interface WebSearchGateInput {
  agentId: string;
  identity: EgressIdentity;
  via: string | undefined;
  host: string;
  path: string;
  body: ModelCallBody | undefined;
  sessionId: string | null | undefined;
  signal?: AbortSignal;
  stillHeld?: () => Promise<boolean>;
}

export type WebSearchGateOutcome =
  | { readonly pass: true; readonly released: boolean }
  | { readonly pass: false; readonly response: WebSearchRefusal };

export interface WebSearchGate {
  check(input: WebSearchGateInput): Promise<WebSearchGateOutcome>;
}

export interface CreateWebSearchGateDeps extends WebSearchHoldDeps {
  control: WebSearchControl;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the install has a search key, so an agent with web search control on has the platform's own search tool. A native search is then refused in favour of the tool and never held. */
  platformSearch?: boolean;
}

const PASS: WebSearchGateOutcome = { pass: true, released: false };

function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

// UNIT_BOUNDARY_DESCRIPTION: the step of the ext_authz gate that holds web searches for an agent with web search control on. It reads the whole body of each model call and finds a Messages call that declares a native web search tool; the agent's web search rule answers it, unless the query the call shows looks like it holds personal data or a secret, which always waits for the owner; otherwise the shared hold decision refuses it at once (a channel turn nobody attends, a released Slack turn, or a scheduled run whose owner cannot get cards) or holds it as a web search approval, which a retry of the same search joins and an approve once given after its client left still lets through once; a held retry that joins an approval a refused search filed makes it wait again. A refused search is answered as a failed search, so the agent keeps working. On an install with a search key (`platformSearch`) no search is held here: a Messages search is answered as a failed search that names the platform's own search tool, whatever the rule says. Every other call passes on to the gate's other checks.
export function createWebSearchGate(
  deps: CreateWebSearchGateDeps,
): WebSearchGate {
  function log(
    level: "info" | "warn",
    input: WebSearchGateInput,
    fields: Parameters<WebSearchHoldLog>[1],
  ): void {
    securityLog(
      level,
      fields.decision === "hold" ? "web_search.hold" : "web_search.decision",
      {
        category: "egress",
        actor: input.identity.ownerSub,
        actorKind: "agent",
        surface: "ext-authz",
        agentId: input.identity.agentId,
        target: input.host,
        decision: fields.decision,
        ...(fields.reason ? { reason: fields.reason } : {}),
        ...(fields.correlationId
          ? { correlationId: fields.correlationId }
          : {}),
        detail: {
          path: input.path.split("?")[0],
          via: input.via,
          ...fields.detail,
        },
      },
    );
  }

  return {
    async check(input) {
      if (!(await deps.control.isOn(input.agentId))) return PASS;
      const body = input.body;
      if (!body || !body.sent) {
        if (!body?.declared) return PASS;
        log("warn", input, { decision: "deny", reason: "body-not-read" });
        return { pass: false, response: bodyNotReadRefusal() };
      }
      const endpoint = modelEndpointOf(input.path);
      if (endpoint === "file-batch") {
        log("warn", input, { decision: "deny", reason: "file-batch" });
        return { pass: false, response: fileBatchRefusal() };
      }
      const text = body.partial ? null : decodedUtf8(body.bytes);
      const request =
        text === null
          ? { kind: "unreadable" as const }
          : readWebSearchRequest(text);
      if (request.kind === "none" || endpoint === "count") return PASS;
      if (request.kind === "unreadable") {
        if (endpoint === "none") return PASS;
        log("warn", input, { decision: "deny", reason: "unreadable-body" });
        return { pass: false, response: unreadableBodyRefusal() };
      }
      if (request.kind === "provider-search") {
        log("warn", input, { decision: "deny", reason: "provider-search" });
        return { pass: false, response: providerSearchRefusal() };
      }

      const query = shownQuery(request.query);
      if (deps.platformSearch) {
        log("warn", input, {
          decision: "deny",
          reason: "platform-tool",
          detail: { queryKnown: query !== null },
        });
        return {
          pass: false,
          response: refusedWebSearch({
            endpoint,
            stream: request.stream,
            model: request.model,
            query,
            reason: "platform-tool",
          }),
        };
      }
      const outcome = await holdWebSearch(deps, {
        agentId: input.agentId,
        identity: input.identity,
        query,
        wholeQuery: request.query,
        key:
          request.query !== null
            ? `query:${sha256(request.query)}`
            : `body:${sha256(body.bytes)}`,
        via: input.via,
        sessionId: input.sessionId,
        ...(input.signal ? { signal: input.signal } : {}),
        ...(input.stillHeld ? { stillHeld: input.stillHeld } : {}),
        log: (level, fields) => {
          log(level, input, fields);
        },
      });
      const refuse = (
        reason: WebSearchRefusalReason,
        flagged?: readonly SensitiveDataKind[],
      ): WebSearchGateOutcome => ({
        pass: false,
        response: refusedWebSearch({
          endpoint,
          stream: request.stream,
          model: request.model,
          query,
          reason,
          ...(flagged ? { flagged } : {}),
        }),
      });
      return match(outcome)
        .with({ kind: "allow" }, ({ released }): WebSearchGateOutcome =>
          released ? { pass: true, released: true } : PASS,
        )
        .with({ kind: "refuse" }, ({ reason, flagged }) =>
          refuse(reason, flagged),
        )
        .with({ kind: "waiting" }, () => refuse("denied"))
        .exhaustive();
    },
  };
}
