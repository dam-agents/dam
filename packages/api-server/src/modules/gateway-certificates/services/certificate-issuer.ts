import { certifiableHostName } from "../domain/host-name.js";

export interface IssuedCertificate {
  chainPem: string;
  keyPem: string;
  notAfter: Date;
}

// UNIT_BOUNDARY_DESCRIPTION: signs a serving certificate for one host name with the install's gateway intermediate. Null when the install has no intermediate to sign with.
export interface SigningAuthority {
  sign(hostName: string): Promise<IssuedCertificate | null>;
}

export type IssueRefusal =
  "not-restricted" | "bad-name" | "too-many-names" | "no-authority";

export type IssueResult =
  | { ok: true; certificate: IssuedCertificate }
  | { ok: false; reason: IssueRefusal };

// UNIT_BOUNDARY_DESCRIPTION: decides whether an Agent's gateway gets a serving certificate for a host name the agent asked for, and has it signed. Only a Restricted Agent's gateway gets one, since only that gateway decrypts hosts no Connection names. The name must be a certifiable host name. An Agent gets certificates for a bounded number of different names, counted since the server started, so an agent that invents names cannot make the server sign without end; a name already counted is signed again.
export interface CertificateIssuer {
  issue(agentId: string, hostName: string): Promise<IssueResult>;
}

export function createCertificateIssuer(deps: {
  isRestricted(agentId: string): Promise<boolean>;
  authority: SigningAuthority;
  maxNamesPerAgent: number;
}): CertificateIssuer {
  const namesOf = new Map<string, Set<string>>();
  return {
    async issue(agentId, hostName) {
      const name = certifiableHostName(hostName);
      if (name === null) return { ok: false, reason: "bad-name" };
      if (!(await deps.isRestricted(agentId)))
        return { ok: false, reason: "not-restricted" };
      const names = namesOf.get(agentId) ?? new Set<string>();
      if (!names.has(name) && names.size >= deps.maxNamesPerAgent)
        return { ok: false, reason: "too-many-names" };
      const held = names.has(name);
      names.add(name);
      namesOf.set(agentId, names);
      const certificate = await deps.authority.sign(name);
      if (certificate === null) {
        if (!held) names.delete(name);
        return { ok: false, reason: "no-authority" };
      }
      return { ok: true, certificate };
    },
  };
}
