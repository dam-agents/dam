import { runMigrations } from "db";
import {
  MIGRATIONS_FOLDER,
  TEMPLATE_DATABASE,
  asSuperuser,
  databaseUrl,
  dropDatabase,
} from "./fresh-database.js";

/* UNIT_BOUNDARY_DESCRIPTION: the db suite's global setup. It migrates the
 * template every file's database is copied from, once per run, and drops it at
 * teardown. A template left by a run that was killed is dropped first, so a run
 * always starts from this branch's migrations; the template alone answers
 * with warnings only, so the migrations' notices stay out of the output, and a
 * copy does not inherit that setting. runMigrations closes its own
 * connection, and a copy needs the template to have none. The checkpoint
 * writes the template's pages once: every DROP DATABASE forces one, and
 * without it the first file to drop its copy would wait for the template's
 * pages instead. Without
 * TEST_DATABASE_SERVER_URL there is no server to set up: only the controller's
 * check of control-grants against its own database runs then. */

export async function setup(): Promise<void> {
  const server = process.env.TEST_DATABASE_SERVER_URL;
  if (!server) return;
  await dropDatabase(server, TEMPLATE_DATABASE);
  await asSuperuser(server, async (client) => {
    await client`CREATE DATABASE ${client(TEMPLATE_DATABASE)}`;
    await client`ALTER DATABASE ${client(TEMPLATE_DATABASE)} SET client_min_messages = warning`;
  });
  const started = performance.now();
  await runMigrations(
    databaseUrl(server, TEMPLATE_DATABASE),
    MIGRATIONS_FOLDER,
  );
  const migrated = performance.now();
  await asSuperuser(server, (client) => client`CHECKPOINT`);
  process.stdout.write(
    `migrated ${TEMPLATE_DATABASE} in ${Math.round(migrated - started)} ms, checkpointed in ${Math.round(performance.now() - migrated)} ms\n`,
  );
}

export async function teardown(): Promise<void> {
  const server = process.env.TEST_DATABASE_SERVER_URL;
  if (!server) return;
  await dropDatabase(server, TEMPLATE_DATABASE);
}
