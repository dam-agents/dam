import { randomBytes } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDb } from "db";

/* UNIT_BOUNDARY_DESCRIPTION: one disposable database per test file, on the
 * server TEST_DATABASE_SERVER_URL names as a superuser. The run's global setup
 * migrates one template database once; each file's database is a copy of it
 * under a new name, so no file sees another's rows and no file runs the
 * migrations again. A file drops its database when it is done. */

export const MIGRATIONS_FOLDER = fileURLToPath(
  new URL("../../../../db/drizzle", import.meta.url),
);

export const TEMPLATE_DATABASE = "platform_template";

export const SERVER_URL_HINT =
  "TEST_DATABASE_SERVER_URL must name a disposable PostgreSQL server as a superuser, e.g. postgresql://postgres@localhost:5432";

export type FreshDatabase = {
  name: string;
  url: string;
  drop: () => Promise<void>;
};

type Client = ReturnType<typeof createDb>["sql"];

export function serverUrl(): string {
  const url = process.env.TEST_DATABASE_SERVER_URL;
  if (!url) throw new Error(SERVER_URL_HINT);
  return url;
}

export function databaseUrl(server: string, database: string): string {
  const url = new URL(server);
  url.pathname = `/${database}`;
  return url.toString();
}

export async function asSuperuser(
  server: string,
  run: (client: Client) => Promise<unknown>,
): Promise<void> {
  const { sql: client } = createDb(server, { poolMax: 1 });
  try {
    await client`SET client_min_messages = warning`;
    await run(client);
  } finally {
    await client.end({ timeout: 5 });
  }
}

export const dropDatabase = (server: string, name: string): Promise<void> =>
  asSuperuser(
    server,
    (client) => client`DROP DATABASE IF EXISTS ${client(name)} WITH (FORCE)`,
  );

export async function freshDatabase(
  opts: { migrated?: boolean } = {},
): Promise<FreshDatabase> {
  const server = serverUrl();
  const name = `test_${process.pid}_${randomBytes(6).toString("hex")}`;
  await asSuperuser(server, (client) =>
    opts.migrated === false
      ? client`CREATE DATABASE ${client(name)}`
      : client`CREATE DATABASE ${client(name)} TEMPLATE ${client(TEMPLATE_DATABASE)}`,
  );
  return {
    name,
    url: databaseUrl(server, name),
    drop: () => dropDatabase(server, name),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: a copy of the migrations folder that ends at the
 * migration numbered `last`, so a test builds a database up to the release
 * before the one it checks, fills it, and then runs that release alone. The
 * caller removes the folder. */
export function migrationsUpTo(last: number, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `${prefix}-`));
  cpSync(MIGRATIONS_FOLDER, dir, { recursive: true });
  const journalPath = join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: { idx: number; tag: string }[];
  };
  const dropped = journal.entries.filter((e) => e.idx > last);
  journal.entries = journal.entries.filter((e) => e.idx <= last);
  writeFileSync(journalPath, `${JSON.stringify(journal, null, 2)}\n`);
  for (const entry of dropped) rmSync(join(dir, `${entry.tag}.sql`));
  const left = readdirSync(dir).filter((f) => f.endsWith(".sql"));
  if (left.length !== last + 1)
    throw new Error(
      `expected ${last + 1} migrations in the copy, found ${left.length}`,
    );
  return dir;
}
