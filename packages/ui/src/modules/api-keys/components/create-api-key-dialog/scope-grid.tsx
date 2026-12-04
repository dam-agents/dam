import type { Scope } from "api-server-api";

import { CheckboxItem } from "@/components/ui/checkbox";
import { SectionLabel } from "@/components/ui/section-label";

import { impliedBy, scopeRows, verbLabel } from "../../lib/scope-rows.js";

export interface ScopeColumn {
  key: string;
  label: string;
  held: ReadonlySet<Scope>;
  onToggle: (scope: Scope) => void;
}

interface Props {
  scopes: readonly Scope[];
  columns: readonly ScopeColumn[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the scopes a key may hold, one row per thing, and a box for each verb in each column: one column for an owner key, two for an Agent key — on its Agent and on that Agent's sub-agents. A read that a managed thing includes shows as held and cannot be unticked apart from it. */
export function ScopeGrid({ scopes, columns }: Props) {
  const rows = scopeRows(scopes);
  return (
    <div role="group" aria-label="Scopes" className="space-y-1">
      {columns.length > 1 && (
        <div
          className="grid gap-2 px-2"
          style={{
            gridTemplateColumns: `minmax(0,1fr) repeat(${columns.length}, 10rem)`,
          }}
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
          style={{
            gridTemplateColumns: `minmax(0,1fr) repeat(${columns.length}, 10rem)`,
          }}
        >
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">{row.title}</p>
            <p className="text-xs text-muted-foreground">{row.about}</p>
          </div>
          {columns.map((column) => (
            <div key={column.key} className="flex flex-wrap gap-x-3 gap-y-1">
              {row.scopes.map((scope) => {
                const implied = impliedBy(column.held, scope);
                return (
                  <CheckboxItem
                    key={scope}
                    id={`api-key-${column.key}-${scope}`}
                    aria-label={`${scope}${columns.length > 1 ? `, ${column.label}` : ""}`}
                    label={verbLabel(scope)}
                    checked={implied || column.held.has(scope)}
                    disabled={implied}
                    onCheckedChange={() => column.onToggle(scope)}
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
