import type { Permission } from "api-server-api";

import { CheckboxItem } from "@/components/ui/checkbox";
import { SectionLabel } from "@/components/ui/section-label";

import {
  impliedBy,
  permissionRows,
  verbLabel,
} from "../../lib/permission-rows.js";

export interface PermissionColumn {
  key: string;
  label: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the permissions a box shows for in this column: what a key may hold there. */
  offered: readonly Permission[];
  held: ReadonlySet<Permission>;
  onToggle: (permission: Permission) => void;
}

interface Props {
  columns: readonly PermissionColumn[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the permissions a key may hold, one row per thing, and in each column a box for each verb that column offers: one column for a person's key, two for a key made for an Agent — on that Agent and on its sub-agents. A thing a column does not offer shows no box there. A read that a managed thing includes shows as held and cannot be unticked apart from it. */
export function PermissionGrid({ columns }: Props) {
  const rows = permissionRows([...new Set(columns.flatMap((c) => c.offered))]);
  const template = `minmax(0,1fr) repeat(${columns.length}, 10rem)`;
  return (
    <div role="group" aria-label="Permissions" className="space-y-1">
      {columns.length > 1 && (
        <div
          className="grid gap-2 px-2"
          style={{ gridTemplateColumns: template }}
        >
          <span />
          {columns.map((c) => (
            <SectionLabel key={c.key} className="block">
              {c.label}
            </SectionLabel>
          ))}
        </div>
      )}
      {rows.map((row) => (
        <div
          key={row.thing}
          className="grid items-start gap-2 rounded-lg p-2 hover:bg-muted/40"
          style={{ gridTemplateColumns: template }}
        >
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">{row.title}</p>
            <p className="text-xs text-muted-foreground">{row.about}</p>
          </div>
          {columns.map((column) => (
            <div key={column.key} className="flex flex-wrap gap-x-3 gap-y-1">
              {row.permissions
                .filter((permission) => column.offered.includes(permission))
                .map((permission) => {
                  const implied = impliedBy(column.held, permission);
                  return (
                    <CheckboxItem
                      key={permission}
                      id={`api-key-${column.key}-${permission}`}
                      aria-label={`${permission}${columns.length > 1 ? `, ${column.label}` : ""}`}
                      label={verbLabel(permission)}
                      checked={implied || column.held.has(permission)}
                      disabled={implied}
                      onCheckedChange={() => column.onToggle(permission)}
                      className="w-auto"
                    />
                  );
                })}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
