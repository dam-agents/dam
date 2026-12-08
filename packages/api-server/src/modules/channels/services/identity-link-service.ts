import { emit, EventType } from "../../../events.js";
import type {
  IdentityLink,
  IdentityLinkSource,
} from "../infrastructure/identity-links-repository.js";

export interface ExternalLink {
  externalUserId: string;
  teamId: string | null;
  source: IdentityLinkSource;
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a Slack identity link lets its person answer an agent's requests in Slack. One that a sign-in made does. One that the DM Bridge's email pairing made does only in a workspace the operator trusts, because the pairing proves nothing from Slack's side, and never when the link names no workspace. The trust list is read on every call, so an operator who drops a workspace stops its email links answering at once. */
export function linkAnswersApprovals(
  link: Pick<ExternalLink, "source" | "teamId">,
  trustedWorkspaces: readonly string[],
): boolean {
  return (
    link.source === "oauth" ||
    (link.teamId !== null && trustedWorkspaces.includes(link.teamId))
  );
}

export interface IdentityLinkService {
  resolve(provider: string, externalUserId: string): Promise<string | null>;
  resolveLink(
    provider: string,
    externalUserId: string,
  ): Promise<{
    keycloakSub: string;
    source: IdentityLinkSource;
    teamId: string | null;
  } | null>;
  externalUsersOf(provider: string, keycloakSub: string): Promise<string[]>;
  externalLinksOf(
    provider: string,
    keycloakSub: string,
  ): Promise<ExternalLink[]>;
  link(
    provider: string,
    externalUserId: string,
    keycloakSub: string,
    teamId?: string,
  ): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: reports a link this platform made, for the
   *  attribution that reads it. Only the caller whose insert created the row
   *  may announce it — announcing a row somebody else proved would attribute
   *  their account to the wrong person. */
  announceLink(
    provider: string,
    externalUserId: string,
    keycloakSub: string,
  ): void;
  unlink(provider: string, externalUserId: string): Promise<void>;
}

export function createIdentityLinkService(deps: {
  findByExternalUser: (
    provider: string,
    externalUserId: string,
  ) => Promise<IdentityLink | null>;
  findExternalUsers: (
    provider: string,
    keycloakSub: string,
  ) => Promise<string[]>;
  findExternalLinks: (
    provider: string,
    keycloakSub: string,
  ) => Promise<ExternalLink[]>;
  upsert: (
    provider: string,
    externalUserId: string,
    keycloakSub: string,
    teamId?: string,
  ) => Promise<void>;
  delete: (provider: string, externalUserId: string) => Promise<void>;
}): IdentityLinkService {
  return {
    async resolve(provider, externalUserId) {
      const link = await deps.findByExternalUser(provider, externalUserId);
      return link?.keycloakSub ?? null;
    },

    async resolveLink(provider, externalUserId) {
      const link = await deps.findByExternalUser(provider, externalUserId);
      return link
        ? {
            keycloakSub: link.keycloakSub,
            source: link.source,
            teamId: link.teamId,
          }
        : null;
    },

    async externalUsersOf(provider, keycloakSub) {
      return deps.findExternalUsers(provider, keycloakSub);
    },

    async externalLinksOf(provider, keycloakSub) {
      return deps.findExternalLinks(provider, keycloakSub);
    },

    async link(provider, externalUserId, keycloakSub, teamId) {
      await deps.upsert(provider, externalUserId, keycloakSub, teamId);
      emit({
        type: EventType.IdentityLinked,
        provider,
        externalUserId,
        keycloakSub,
      });
    },

    announceLink(provider, externalUserId, keycloakSub) {
      emit({
        type: EventType.IdentityLinked,
        provider,
        externalUserId,
        keycloakSub,
      });
    },

    async unlink(provider, externalUserId) {
      await deps.delete(provider, externalUserId);
    },
  };
}
