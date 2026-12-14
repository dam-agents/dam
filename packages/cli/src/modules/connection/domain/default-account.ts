import {
  contestedDefaultAccounts,
  preferenceGroupOf,
  type AgentConnections,
  type ConnectionView,
  type DefaultAccountKindId,
} from "api-server-api";

export type AgentGrant = AgentConnections["connections"][number];

export interface DefaultMark {
  kind: DefaultAccountKindId;
  scope: string;
  active: boolean;
}

export function isDefaultAccount(connection: ConnectionView): boolean {
  return preferenceGroupOf(connection.contributions) !== undefined;
}

export function defaultMarks(
  granted: readonly ConnectionView[],
  grants: ReadonlyMap<string, AgentGrant>,
): Map<string, DefaultMark> {
  const groups = contestedDefaultAccounts(
    granted.map((c) => {
      const grant = grants.get(c.id);
      return {
        id: c.id,
        name: c.name,
        preferred: grant?.preferred ?? false,
        ...(grant && { grantedAt: grant.grantedAt }),
        contributions: c.contributions,
      };
    }),
  );
  return new Map(
    groups.flatMap((group) =>
      group.accounts.map((account) => [
        account.connectionId,
        { kind: group.kind, scope: group.scope, active: account.active },
      ]),
    ),
  );
}

export function defaultCell(mark: DefaultMark | undefined): string {
  if (!mark) return "—";
  return mark.active ? "yes" : "no";
}
