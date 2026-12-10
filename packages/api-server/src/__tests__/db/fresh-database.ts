import { randomBytes } from "node:crypto";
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
