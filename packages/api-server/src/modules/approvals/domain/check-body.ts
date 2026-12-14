// UNIT_BOUNDARY_DESCRIPTION: the body of a request as the gateway handed it to the check. A gateway chain that checks bodies sends the whole body; a chain that does not sends none, and `declared` then says whether the request's length headers say it has a body at all.
export type GatewayBody =
  | { readonly sent: false; readonly declared: boolean }
  | {
      readonly sent: true;
      readonly partial: boolean;
      readonly bytes: Uint8Array;
    };

export type GatewayBodyReading =
  | { readonly kind: "absent" }
  | { readonly kind: "unsent"; readonly declared: boolean }
  | { readonly kind: "unreadable" }
  | { readonly kind: "text"; readonly text: string };

const decoder = new TextDecoder("utf-8", { fatal: true });

// UNIT_BOUNDARY_DESCRIPTION: the one reading of a request body that every step of the egress check shares, so each step decides on the same four cases and none reads a body its own way. `absent` is a check that carried no HTTP request. `unsent` is a body the gateway did not send with the check. `unreadable` is a body sent in part, or one whose bytes are not valid UTF-8, since the upstream could still read it another way. `text` is the whole body.
export function readGatewayBody(
  body: GatewayBody | undefined,
): GatewayBodyReading {
  if (!body) return { kind: "absent" };
  if (!body.sent) return { kind: "unsent", declared: body.declared };
  if (body.partial) return { kind: "unreadable" };
  try {
    return { kind: "text", text: decoder.decode(body.bytes) };
  } catch {
    return { kind: "unreadable" };
  }
}
