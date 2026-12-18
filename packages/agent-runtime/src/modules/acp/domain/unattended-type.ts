import { sessionTypeSchema } from "agent-runtime-api";
import { match } from "ts-pattern";

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether nobody watches a session of this type:
 * a messenger's, a schedule's, or the one a page's prompt opens. Such a
 * session drops its own tool approval and its log leaves memory once its
 * harness closes it. A Page Conversation is attended like a chat, because
 * its owner follows it from the page, so it keeps its own tool approval and
 * asks as a chat does. A type the runtime does not know counts as attended.
 */
export function unattendedType(type: string | undefined): boolean {
  const parsed = sessionTypeSchema.safeParse(type);
  return (
    parsed.success &&
    match(parsed.data)
      .with(
        "channel_slack",
        "channel_telegram",
        "artifact",
        "schedule_cron",
        "schedule_once",
        () => true,
      )
      .with(
        "regular",
        "cli_run",
        "invocation",
        "page_conversation",
        () => false,
      )
      .exhaustive()
  );
}
