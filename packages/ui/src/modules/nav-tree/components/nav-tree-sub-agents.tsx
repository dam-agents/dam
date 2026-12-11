import type { ReactNode } from "react";
import { Children } from "react";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the groups of an Agent's sub-agents in the tree,
 * one level in under the Agent's own group, named for a screen reader as its
 * sub-agents. An Agent with none has nothing here, so it looks as it did.
 */
export function NavTreeSubAgents({
  parent,
  children,
}: {
  parent: { name: string };
  children: ReactNode;
}) {
  if (Children.toArray(children).length === 0) return null;
  return (
    <div
      role="group"
      aria-label={`Sub-agents of ${parent.name}`}
      data-testid="nav-tree-sub-agents"
      className="pl-5"
    >
      {children}
    </div>
  );
}
