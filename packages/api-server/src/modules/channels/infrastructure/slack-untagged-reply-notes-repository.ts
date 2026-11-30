import type { Db } from "db";
import { slackUntaggedReplyNotes, sql } from "db";
import type { SubPseudonymizer } from "../../../core/sub-pseudonymizer.js";
import {
  NEW_USER_LESSON_GAP_MS,
  NEW_USER_LESSON_WINDOW_MS,
  newUserLessonDue,
  type NewUserLesson,
} from "../domain/untagged-reply-note.js";

export interface SlackUntaggedReplyNotes {
  used(slackUserId: string, opts: { tagged: boolean }): Promise<void>;
  due(slackUserId: string): Promise<boolean>;
  claim(slackUserId: string): Promise<boolean>;
  usedCommand(slackUserId: string): Promise<void>;
  claimMenuTip(slackUserId: string): Promise<boolean>;
}

/** UNIT_BOUNDARY_DESCRIPTION: Keeps, per person, what the two lessons for new
 *  Slack users need to know across restarts and replicas. `used` records a
 *  person's first use of the platform in Slack, and a tag after an earlier
 *  note graduates them from the note. `due` reads whether they may get the
 *  note now. `usedCommand` records their first slash command, which graduates
 *  them from the menu tip. `claim` and `claimMenuTip` record a lesson as shown
 *  only when it is still due, in one statement, so two replicas that both
 *  decided to send it cannot both win. */
export function createSlackUntaggedReplyNotesRepository(
  db: Db,
  pseudo: SubPseudonymizer,
): SlackUntaggedReplyNotes {
  const t = slackUntaggedReplyNotes;
  const lessonDue = (
    notedAt: typeof t.lastNotedAt | typeof t.menuTipNotedAt,
    graduatedAt: typeof t.graduatedAt | typeof t.commandUsedAt,
  ) => sql`${graduatedAt} IS NULL
    AND ${t.firstUsedAt} > now() - make_interval(secs => ${NEW_USER_LESSON_WINDOW_MS / 1000})
    AND (${notedAt} IS NULL
      OR ${notedAt} <= now() - make_interval(secs => ${NEW_USER_LESSON_GAP_MS / 1000}))`;
  const noteDue = lessonDue(t.lastNotedAt, t.graduatedAt);
  const menuTipDue = lessonDue(t.menuTipNotedAt, t.commandUsedAt);

  async function firstUse(actorHash: string): Promise<void> {
    await db.insert(t).values({ actorHash }).onConflictDoNothing();
  }

  return {
    async used(slackUserId, opts) {
      const actorHash = pseudo.hashSub(slackUserId);
      if (!opts.tagged) return firstUse(actorHash);
      await db
        .insert(t)
        .values({ actorHash })
        .onConflictDoUpdate({
          target: t.actorHash,
          set: { graduatedAt: sql`now()` },
          setWhere: sql`${t.lastNotedAt} IS NOT NULL AND ${t.graduatedAt} IS NULL`,
        });
    },
    async due(slackUserId) {
      const actorHash = pseudo.hashSub(slackUserId);
      await firstUse(actorHash);
      const rows = await db
        .select({ actorHash: t.actorHash })
        .from(t)
        .where(sql`${t.actorHash} = ${actorHash} AND ${noteDue}`);
      return rows.length > 0;
    },
    async claim(slackUserId) {
      const actorHash = pseudo.hashSub(slackUserId);
      const claimed = await db
        .update(t)
        .set({ lastNotedAt: sql`now()` })
        .where(sql`${t.actorHash} = ${actorHash} AND ${noteDue}`)
        .returning({ actorHash: t.actorHash });
      return claimed.length > 0;
    },
    async usedCommand(slackUserId) {
      await db
        .insert(t)
        .values({
          actorHash: pseudo.hashSub(slackUserId),
          commandUsedAt: sql`now()`,
        })
        .onConflictDoUpdate({
          target: t.actorHash,
          set: { commandUsedAt: sql`now()` },
          setWhere: sql`${t.commandUsedAt} IS NULL`,
        });
    },
    async claimMenuTip(slackUserId) {
      const actorHash = pseudo.hashSub(slackUserId);
      await firstUse(actorHash);
      const claimed = await db
        .update(t)
        .set({ menuTipNotedAt: sql`now()` })
        .where(sql`${t.actorHash} = ${actorHash} AND ${menuTipDue}`)
        .returning({ actorHash: t.actorHash });
      return claimed.length > 0;
    },
  };
}

/** UNIT_BOUNDARY_DESCRIPTION: The same record in the worker's memory, for
 *  tests and for a worker run without a database. The clock is injectable so
 *  a test can step past the lessons' three-week and one-week limits. */
export function createMemorySlackUntaggedReplyNotes(
  opts: {
    now?: () => Date;
    learners?: Map<string, NewUserLesson>;
  } = {},
): SlackUntaggedReplyNotes {
  const now = opts.now ?? (() => new Date());
  const learners = opts.learners ?? new Map<string, NewUserLesson>();
  type MenuTip = { notedAt: Date | null; commandUsedAt: Date | null };
  const menuTips = new Map<string, MenuTip>();
  const learnerOf = (slackUserId: string): NewUserLesson => {
    const known = learners.get(slackUserId);
    if (known) return known;
    const fresh = { firstUsedAt: now(), lastNotedAt: null, graduatedAt: null };
    learners.set(slackUserId, fresh);
    return fresh;
  };
  const menuTipOf = (slackUserId: string): MenuTip => {
    const known = menuTips.get(slackUserId);
    if (known) return known;
    const fresh: MenuTip = { notedAt: null, commandUsedAt: null };
    menuTips.set(slackUserId, fresh);
    return fresh;
  };
  return {
    async used(slackUserId, { tagged }) {
      const learner = learnerOf(slackUserId);
      if (tagged && learner.lastNotedAt !== null && !learner.graduatedAt)
        learner.graduatedAt = now();
    },
    async due(slackUserId) {
      return newUserLessonDue(learnerOf(slackUserId), now());
    },
    async claim(slackUserId) {
      const learner = learnerOf(slackUserId);
      if (!newUserLessonDue(learner, now())) return false;
      learner.lastNotedAt = now();
      return true;
    },
    async usedCommand(slackUserId) {
      learnerOf(slackUserId);
      const tip = menuTipOf(slackUserId);
      tip.commandUsedAt ??= now();
    },
    async claimMenuTip(slackUserId) {
      const tip = menuTipOf(slackUserId);
      const lesson = {
        firstUsedAt: learnerOf(slackUserId).firstUsedAt,
        lastNotedAt: tip.notedAt,
        graduatedAt: tip.commandUsedAt,
      };
      if (!newUserLessonDue(lesson, now())) return false;
      tip.notedAt = now();
      return true;
    },
  };
}
