export const NEW_USER_LESSON_WINDOW_MS = 21 * 24 * 60 * 60 * 1000;

export const NEW_USER_LESSON_GAP_MS = 7 * 24 * 60 * 60 * 1000;

export const UNTAGGED_NOTE_QUIET_MS = 60 * 1000;

export interface NewUserLesson {
  firstUsedAt: Date;
  lastNotedAt: Date | null;
  graduatedAt: Date | null;
}

/** UNIT_BOUNDARY_DESCRIPTION: Whether a person may get one of the short
 *  lessons for new Slack users: the note that their untagged reply did not
 *  reach the Agent, or the menu tip that names the slash command. A lesson
 *  goes only to a person who first used the platform in Slack less than three
 *  weeks ago, who has not had it in the last week, and who has not graduated
 *  from it — for the note, tagged the bot after an earlier note; for the tip,
 *  ran the slash command. So a new user sees each lesson at most three times. */
export function newUserLessonDue(lesson: NewUserLesson, now: Date): boolean {
  if (lesson.graduatedAt !== null) return false;
  if (now.getTime() - lesson.firstUsedAt.getTime() >= NEW_USER_LESSON_WINDOW_MS)
    return false;
  return (
    lesson.lastNotedAt === null ||
    now.getTime() - lesson.lastNotedAt.getTime() >= NEW_USER_LESSON_GAP_MS
  );
}
