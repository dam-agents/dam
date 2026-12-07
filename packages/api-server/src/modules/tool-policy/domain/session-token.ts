import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";

const ALGORITHM = "HS256";

const claimsSchema = z.object({
  agent: z.string().min(1),
  ref: z.string().min(1),
  iat: z.number(),
});

export interface SessionTokenClaims {
  agentId: string;
  ref: string;
}

export interface SessionTokens {
  issue(agentId: string, ref: string): Promise<string>;
  verify(token: string): Promise<SessionTokenClaims | null>;
}

/* UNIT_BOUNDARY_DESCRIPTION: the Session token, a JWT signed with HMAC-SHA256 under a key only the api-server holds, which names one Agent and one of its Session references, with its issue time. The runtime asks for it for each Session it starts and every Connection's MCP entry of that Session carries it, so the gate decides a tool call for the people of the Session the api-server named, not one the call claims. `verify` answers the token's Agent and reference, or null for a token that is malformed, altered, signed with another key or algorithm, or lacks a claim; the token has no expiry, since a harness reads an entry's headers once for the whole life of a Session. */
export function createSessionTokens(signingKey: string): SessionTokens {
  if (!signingKey) throw new Error("the Session token key is empty");
  const key = new TextEncoder().encode(signingKey);
  return {
    issue: (agentId, ref) =>
      new SignJWT({ agent: agentId, ref })
        .setProtectedHeader({ alg: ALGORITHM, typ: "JWT" })
        .setIssuedAt()
        .sign(key),
    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: [ALGORITHM],
          requiredClaims: ["iat"],
        });
        const claims = claimsSchema.safeParse(payload);
        return claims.success
          ? { agentId: claims.data.agent, ref: claims.data.ref }
          : null;
      } catch {
        return null;
      }
    },
  };
}
