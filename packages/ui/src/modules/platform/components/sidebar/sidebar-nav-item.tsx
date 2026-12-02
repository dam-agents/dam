import type { ReactNode } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { externalLinkProps } from "@/lib/external-link";
import { cn } from "@/lib/utils";

import type { SidebarDestination } from "../../hooks/use-sidebar-destinations.js";

export const SIDEBAR_ITEM =
  "flex h-[34px] w-full items-center gap-3 rounded-lg px-2.5 transition-colors";

export function sidebarItemTone(active: boolean): string {
  return active
    ? "text-primary bg-muted"
    : "text-foreground/80 hover:text-foreground hover:bg-muted";
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: One sidebar entry, its icon and label, or the icon
 * alone with the label as a tooltip on the collapsed rail. An entry with links,
 * such as Help, opens a menu of those outside pages, each in a new tab, beside
 * the entry, its bottom edge level with the entry's.
 */
export function SidebarNavItem({
  label,
  icon: Icon,
  active,
  navigate,
  links,
  expanded,
}: SidebarDestination & { expanded: boolean }) {
  const button = (
    <button
      type="button"
      onClick={links ? undefined : navigate}
      aria-label={expanded ? undefined : label}
      aria-current={active ? "page" : undefined}
      className={cn(SIDEBAR_ITEM, sidebarItemTone(active))}
    >
      <Icon size={16} />
      {expanded && (
        <span className="truncate text-sm font-medium">{label}</span>
      )}
    </button>
  );
  const withTooltip = (child: ReactNode) =>
    expanded ? (
      child
    ) : (
      <Tooltip content={label} side="right">
        {child}
      </Tooltip>
    );
  if (!links) return withTooltip(button);
  return (
    <DropdownMenu>
      {withTooltip(<DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>)}
      <DropdownMenuContent side="right" align="end" className="min-w-48">
        {links.map((link) => (
          <DropdownMenuItem key={link.label} asChild>
            <a href={link.href} {...externalLinkProps} onClick={navigate}>
              <link.icon size={16} />
              {link.label}
            </a>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
