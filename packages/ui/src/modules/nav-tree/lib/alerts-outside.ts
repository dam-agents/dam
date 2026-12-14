const ALERT = "[data-nav-tree-alert]";
const GROUP_HEADER = '[data-testid="nav-tree-group-header"]';
const BOTTOM_ROOM_PX = 8;

export interface AlertsOutside {
  above: HTMLElement[];
  below: HTMLElement[];
}

function visibleTop(el: HTMLElement, boxTop: number): number {
  if (el.dataset.navTreeAlert === "header") return boxTop;
  const header = el.closest("section")?.querySelector(GROUP_HEADER);
  return Math.max(boxTop, header?.getBoundingClientRect().bottom ?? boxTop);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the marked parts of the tree that the scroll box
 * does not show: rows with an unread or failed mark, and folded Agents with an
 * unread or failed Session. A row under its group's sticky header counts as
 * above, since the header hides it.
 */
export function alertsOutside(box: HTMLElement): AlertsOutside {
  const rect = box.getBoundingClientRect();
  const above: HTMLElement[] = [];
  const below: HTMLElement[] = [];
  for (const el of box.querySelectorAll<HTMLElement>(ALERT)) {
    const at = el.getBoundingClientRect();
    if (at.bottom <= visibleTop(el, rect.top)) above.push(el);
    else if (at.top >= rect.bottom - BOTTOM_ROOM_PX) below.push(el);
  }
  return { above, below };
}
