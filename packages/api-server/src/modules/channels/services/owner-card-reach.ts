import { linkAnswersApprovals } from "../domain/slack-approval-link.js";

export type OwnerCardReachKind = "ok" | "unlinked" | "off";

export interface OwnerCardReach {
  reachOf(ownerSub: string, teamId?: string): Promise<OwnerCardReachKind>;
}

// UNIT_BOUNDARY_DESCRIPTION: whether an owner can get request cards in Slack, which decides whether an addressed Slack turn holds a request for that owner or refuses it at once. An owner who does not have the experimental feature on reads as `off`, checked first, so such an owner keeps the behavior from before the feature. `ok` needs a Slack identity link that answers approvals (see `linkAnswersApprovals`) in the workspace its card would go to, whose install is on record with an active credential; a link with no workspace counts only while exactly one install is active, because only then do the cards know which workspace it belongs to, and only for a link made by signing in. Asked for one workspace, only a link there counts. Slack's grant set is not stored, so the scopes are checked when a card is posted, not here.
export function createOwnerCardReach(deps: {
  enabledFor(ownerSub: string): Promise<boolean>;
  linksOf(
    ownerSub: string,
  ): Promise<ReadonlyArray<{ source: string; teamId: string | null }>>;
  installs(): Promise<
    ReadonlyArray<{ teamId: string; credentialState: "active" | "rejected" }>
  >;
  trustedWorkspaces: readonly string[];
}): OwnerCardReach {
  return {
    async reachOf(ownerSub, teamId) {
      if (!(await deps.enabledFor(ownerSub))) return "off";
      const links = await deps.linksOf(ownerSub);
      if (links.length === 0) return "unlinked";
      const active = new Set(
        (await deps.installs())
          .filter((install) => install.credentialState === "active")
          .map((install) => install.teamId),
      );
      const only = active.size === 1 ? [...active][0] : undefined;
      const reachable = links.some((link) => {
        const team = link.teamId ?? only;
        return (
          team !== undefined &&
          active.has(team) &&
          (teamId === undefined || team === teamId) &&
          linkAnswersApprovals(link, team, deps.trustedWorkspaces)
        );
      });
      return reachable ? "ok" : "unlinked";
    },
  };
}
