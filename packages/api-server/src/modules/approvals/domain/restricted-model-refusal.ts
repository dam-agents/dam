import { PLATFORM_REFUSAL_HEADER } from "api-server-api";

export interface RestrictedModelRefusal {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export type RestrictedModelRefusalReason =
  | {
      readonly kind: "outside-model";
      readonly model: string;
      readonly provider: string;
    }
  | {
      readonly kind: "unknown-model";
      readonly model: string;
      readonly provider: string;
    }
  | {
      readonly kind: "refused-path";
      readonly path: string;
      readonly provider: string;
    }
  | { readonly kind: "unreadable" }
  | {
      readonly kind: "rerouted";
      readonly key: string;
      readonly provider: string;
    }
  | {
      readonly kind: "fetches";
      readonly key: string;
      readonly provider: string;
    }
  | { readonly kind: "claude-code-host" };

const REFUSAL = "restricted-model";
const LEAD =
  "Blocked by the egress gateway, not the upstream: this agent is restricted, so it runs internal models only.";
const MAX_SHOWN = 120;

function shown(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, MAX_SHOWN);
}

function reasonText(reason: RestrictedModelRefusalReason): string {
  switch (reason.kind) {
    case "outside-model":
      return `"${shown(reason.model)}" is not an internal model of ${reason.provider}. It was not sent.`;
    case "unknown-model":
      return `${reason.provider}'s model list could not be read yet, so "${shown(reason.model)}" could not be checked. It was not sent. Try again in a moment.`;
    case "refused-path":
      return `Only model calls and model lists reach ${reason.provider} from it, and ${shown(reason.path)} is neither. It was not sent.`;
    case "unreadable":
      return "The model call could not be read whole, so the models it names could not be checked. It was not sent.";
    case "rerouted":
      return `The call sets ${shown(reason.key)}, which could send it from ${reason.provider} to another model provider. It was not sent.`;
    case "fetches":
      return `The call names a file by its address (${shown(reason.key)}), and ${reason.provider} would load it from there. It was not sent. Send the file itself in the message, as base64 data.`;
    case "claude-code-host":
      return "api.anthropic.com is a model provider outside the organization. It was not sent.";
  }
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the answer to a Restricted Agent's model call
 * that the gate refused. It is an error in the shape both the Messages API
 * and the OpenAI APIs use, `error.message`, so the harness shows the reason
 * in the chat as the turn's failure, and the platform's refusal header marks
 * it as the gateway's own answer.
 */
export function restrictedModelRefusal(
  reason: RestrictedModelRefusalReason,
): RestrictedModelRefusal {
  return {
    status: 403,
    headers: {
      "content-type": "application/json",
      [PLATFORM_REFUSAL_HEADER]: REFUSAL,
    },
    body: JSON.stringify({
      type: "error",
      error: {
        type: "permission_error",
        message: `${LEAD} ${reasonText(reason)}`,
      },
    }),
  };
}
