import { match } from "ts-pattern";

/**
 * UNIT_BOUNDARY_DESCRIPTION: which Slack identity links may answer an agent's
 * requests in Slack, and in which workspace. A link made by signing in always
 * may, in every workspace of its install, as before the DM Bridge existed. A
 * link the Bridge's email pairing made may only in the workspace it names, and
 * only while the operator lists that workspace as trusted and the check is
 * made in that same workspace: the pairing proves nothing from Slack's side,
 * so Slack supplying another workspace is a reason to refuse. A source added
 * later answers nothing until it is named here.
 */
export function linkAnswersApprovals(
  link: { source: string; teamId: string | null },
  workspace: string,
  trustedWorkspaces: readonly string[],
): boolean {
  return match(link.source)
    .with("oauth", () => true)
    .with(
      "email",
      () =>
        link.teamId !== null &&
        workspace !== "" &&
        link.teamId === workspace &&
        trustedWorkspaces.includes(workspace),
    )
    .otherwise(() => false);
}
