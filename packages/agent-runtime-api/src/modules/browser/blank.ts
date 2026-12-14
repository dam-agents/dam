const BLANK_ADDRESSES: ReadonlySet<string> = new Set([
  "",
  "about:blank",
  "chrome://newtab/",
  "chrome://new-tab-page/",
  "chrome://new-tab-page-third-party/",
]);

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether a tab's address shows nothing a person
 * would open the browser for: no address, about:blank, or one of Chromium's
 * new-tab pages. The panel names such a tab "New tab", and the agent's
 * browser counts as having a page open only while one of its tabs is not blank.
 */
export function isBlankAddress(url: string): boolean {
  return BLANK_ADDRESSES.has(url);
}
