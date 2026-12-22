export interface DerivedCredential {
  connectionId: string;
  key: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: what an Agent's definition says of its grants for the gateway: the derived credential each grant of its own names, and the Connections it holds as its parent holds them, with that parent. A Connection held through the parent names no credential here: the controller reads the parent's grant of it, so no copy of the parent's credential can outlive a change of it. */
export interface DefinitionGrants {
  derived: DerivedCredential[];
  heldThroughParent: { parent: string; connectionIds: string[] } | null;
}

// UNIT_BOUNDARY_DESCRIPTION: the derived credentials an Agent's gateway is told about, for the Connections it is granted now. A key stored for a Connection the Agent no longer holds is left out, so the gateway is never told of a derived credential for a grant that is gone. The order is the Connections', so the same grants always give the same list and the gateway does not re-render for nothing.
export function derivedCredentialsOf(
  connectionIds: readonly string[],
  stored: readonly DerivedCredential[],
): DerivedCredential[] {
  const byConnection = new Map(stored.map((d) => [d.connectionId, d.key]));
  return connectionIds.flatMap((connectionId) => {
    const key = byConnection.get(connectionId);
    return key === undefined ? [] : [{ connectionId, key }];
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: the grants part of an Agent's definition, for the Connections it is granted now: the list, the derived credential of each grant of its own, and the parent each other one is held through. A Connection held through the parent is never given a credential of its own here, only the key no Secret carries, so the gateway can only take the parent's own, read where the parent's definition names it. */
/* UNIT_BOUNDARY_DESCRIPTION: the derived credential a definition names for a Connection held through the parent. No Secret ever carries this key, as every real one starts with agent-, github- or github-app-, so a controller that does not read the parent, an older one or one under a CRD that drops the parent, sends nothing for the Connection rather than its own, wider Secret. A controller that reads the parent never uses it. */
export const HELD_THROUGH_PARENT_KEY = "held-through-parent";

export function grantsDefinitionOf(
  connectionIds: readonly string[],
  grants: DefinitionGrants,
): {
  grantedConnectionIds: string[];
  derivedCredentials: DerivedCredential[];
  heldThroughParent: { parent: string; connectionIds: string[] } | null;
} {
  const granted = new Set(connectionIds);
  const held = (grants.heldThroughParent?.connectionIds ?? []).filter((id) =>
    granted.has(id),
  );
  const heldSet = new Set(held);
  return {
    grantedConnectionIds: [...connectionIds],
    derivedCredentials: derivedCredentialsOf(connectionIds, [
      ...grants.derived.filter((d) => !heldSet.has(d.connectionId)),
      ...held.map((connectionId) => ({
        connectionId,
        key: HELD_THROUGH_PARENT_KEY,
      })),
    ]),
    heldThroughParent:
      grants.heldThroughParent === null || held.length === 0
        ? null
        : { parent: grants.heldThroughParent.parent, connectionIds: held },
  };
}
