export const BLOCKED_NOTICE_LEAD =
  "Some content was blocked because it loads from another site.";

/**
 * UNIT_BOUNDARY_DESCRIPTION: what the owner's blocked notice tells them to
 * do. With a publishing Agent, the Agent fixes the page; with none, such as
 * an upload or a page whose Agent is gone, no other Agent may republish it,
 * so the owner edits the source or uploads a fixed file.
 */
export function blockedNoticeAction(publishedByAgent: boolean): string {
  return publishedByAgent
    ? "Ask the agent to fix it."
    : "Edit the source or upload a fixed file.";
}
