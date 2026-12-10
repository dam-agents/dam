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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, runMigrations } from "db";
import {
  MIGRATIONS_FOLDER,
  freshDatabase,
  type FreshDatabase,
} from "./fresh-database.js";

// TEST_OVERVIEW: the migration that removes Invocations, on a real database. A database is built up to the migration before it, filled with every kind of child the removed tools could leave behind and every kind of Environment, and then migrated once more. What only a real server can show is what the rows are afterwards. A kept child an Agent launched itself becomes that Agent's sub-agent. A child that used its launcher's rules holds exactly a copy of the active ones, denies with allows, and none of its own, which never counted. A child with rules of its own keeps them, except the ones its launcher worded for it. Every other child keeps its rules and gets no parent. An Environment of an Agent that is no sub-agent becomes that Agent's sub-agent by the same three rules for its network, keeping the platform's own rule it holds for itself; every other Environment gets no parent and keeps its rules. Requests that wait for the owner about a rule an Agent worded for its child go, and no other request does. The two permission names leave stored keys and nothing else about a key changes, the dismissed home feed questions go, and the four tables are dropped with nothing else. The migration is one transaction: a run that fails at its last statement leaves every row and every table as it was.

const LAST_BEFORE = 17;

let database: FreshDatabase;
let client: ReturnType<typeof createDb>["sql"];

const migrate = (folder: string): Promise<void> => {
  const quiet = new URL(database.url);
  quiet.searchParams.set("client_min_messages", "warning");
  return runMigrations(quiet.toString(), folder);
};

const lines = async (query: string): Promise<string> =>
  (await client.unsafe<{ line: string | null }[]>(query))
    .map((r) => r.line ?? "")
    .join("\n");

const exists = async (name: string): Promise<boolean> =>
  (
    await client.unsafe<{ found: boolean }[]>(
      `SELECT to_regclass('${name}') IS NOT NULL AS found`,
    )
  )[0]!.found;

const applied = async (): Promise<number> =>
  Number(
    (
      await client.unsafe<{ n: string }[]>(
        `SELECT count(*)::text AS n FROM drizzle.__drizzle_migrations`,
      )
    )[0]!.n,
  );

const ruleRows = (agent: string): Promise<string> =>
  lines(
    `SELECT host || ' ' || coalesce(port::text, '-') || ' ' || method || ' ' || path_pattern || ' ' || verdict || ' ' || status || ' ' || source || ' by ' || decided_by AS line FROM egress_rules WHERE agent_id = '${agent}' ORDER BY host, status, source`,
  );

const pairs = async (): Promise<string[]> =>
  (
    await lines(
      `SELECT agent_id || '<' || parent_agent_id AS line FROM agent_parents`,
    )
  )
    .split("\n")
    .filter(Boolean)
    .sort();

const CONVERTED = ["kid-a", "kid-b", "kid-n", "kid-s"];
const NOT_CONVERTED = [
  "kid-c",
  "kid-e",
  "kid-f",
  "kid-g",
  "kid-g2",
  "kid-h",
  "kid-i",
  "kid-j",
  "kid-k",
  "kid-l",
  "kid-m1",
  "kid-m2",
];
const OWN_KEPT = ["b-manual", "b-revoked", "s-inherited", "s-manual"];
const OWN_GONE = [
  "a-manual-two",
  "a-manual-mixed",
  "a-revoked-one",
  "n-manual",
];
const FOLLOWING = [
  ["kid-a", "drv-1"],
  ["kid-n", "drv-2"],
];
const ENV_CHANGED = ["env-e1", "env-e1b", "env-e2", "env-e3"];
const ENV_FOLLOWING = [
  ["env-e1", "agent-a"],
  ["env-e1b", "agent-b"],
  ["env-e2", "agent-a"],
];
const ENV_LEFT_OUT = ["env-e5", "env-e6", "env-e7", "env-e8", "env-e9"];
const ENV_PLATFORM = ["e1-platform", "e1b-platform", "e2-platform"];
const ENV_OWN_GONE = ["e1-manual", "e1-manual-evil", "e1b-manual", "e2-manual"];
const SEEDED_INHERITED = [
  "s-inherited",
  "e4-inherited-one",
  "e4-inherited-two",
];
const inList = (ids: string[]): string => ids.map((id) => `'${id}'`).join(", ");

interface Snapshot {
  rulesOfOthers: string;
  connectionGrants: string;
  generations: string;
  allRules: string;
  inheritance: string | null;
  parents: string;
  grants: string | null;
  approvals: string;
  keys: string;
  attention: string;
  relations: string;
  triggers: string;
  otherTables: string;
}

const TOUCHED = new Set([
  "public.egress_rules",
  "public.connection_grants",
  "public.agent_inheritance",
  "public.agent_parents",
  "public.agent_child_egress_grants",
  "public.pending_approvals",
  "public.api_keys",
  "public.attention_state",
  "public.invocations",
  "public.invocation_runs",
]);

async function otherTables(): Promise<string> {
  const tables = await client.unsafe<{ name: string }[]>(
    `SELECT table_schema || '.' || table_name AS name FROM information_schema.tables WHERE table_schema IN ('public', 'control') AND table_type = 'BASE TABLE' ORDER BY 1`,
  );
  const out: string[] = [];
  for (const { name } of tables) {
    if (TOUCHED.has(name)) continue;
    const [schema, table] = name.split(".");
    const row_ =
      name === "control.agents" ? "to_jsonb(t) - 'generation'" : "to_jsonb(t)";
    const [row] = await client.unsafe<{ h: string }[]>(
      `SELECT md5(coalesce(string_agg((${row_})::text, ',' ORDER BY (${row_})::text), '')) AS h FROM "${schema}"."${table}" t`,
    );
    out.push(`${name} ${row!.h}`);
  }
  return out.join("\n");
}

const rowsIfStanding = async (
  table: string,
  query: string,
): Promise<string | null> => ((await exists(table)) ? lines(query) : null);

async function snapshot(): Promise<Snapshot> {
  return {
    rulesOfOthers: await lines(
      `SELECT to_jsonb(r)::text AS line FROM egress_rules r WHERE agent_id NOT IN (${inList([...CONVERTED, ...ENV_CHANGED])}) AND id NOT IN (${inList(SLACK_RULES_GONE)}) ORDER BY id`,
    ),
    connectionGrants: await lines(
      `SELECT connection_id || ' ' || agent_id AS line FROM connection_grants ORDER BY 1`,
    ),
    generations: await lines(
      `SELECT id || ' ' || generation AS line FROM control.agents ORDER BY id`,
    ),
    allRules: await lines(
      `SELECT to_jsonb(r)::text AS line FROM egress_rules r ORDER BY id`,
    ),
    inheritance: await rowsIfStanding(
      "agent_inheritance",
      `SELECT to_jsonb(a)::text AS line FROM agent_inheritance a ORDER BY agent_id`,
    ),
    parents: await lines(
      `SELECT to_jsonb(p)::text AS line FROM agent_parents p ORDER BY agent_id`,
    ),
    grants: await rowsIfStanding(
      "agent_child_egress_grants",
      `SELECT to_jsonb(g)::text AS line FROM agent_child_egress_grants g ORDER BY agent_id`,
    ),
    approvals: await lines(
      `SELECT to_jsonb(a)::text AS line FROM pending_approvals a ORDER BY id`,
    ),
    keys: await lines(
      `SELECT to_jsonb(k)::text AS line FROM api_keys k ORDER BY id`,
    ),
    attention: await lines(
      `SELECT to_jsonb(s)::text AS line FROM attention_state s ORDER BY user_sub, item_kind, item_id`,
    ),
    relations: await lines(
      `SELECT n.nspname || '.' || c.relname || ':' || c.relkind::text AS line FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast') AND n.nspname NOT LIKE 'pg_temp%' AND n.nspname NOT LIKE 'pg_toast_temp%' AND c.relkind IN ('r', 'p', 'v', 'm', 'i', 'I', 'S', 'f') ORDER BY 1`,
    ),
    triggers: await lines(
      `SELECT c.relname || '.' || t.tgname AS line FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal ORDER BY 1`,
    ),
    otherTables: await otherTables(),
  };
}

function migrationsUpTo(last: number): string {
  const dir = mkdtempSync(join(tmpdir(), "remove-invocations-"));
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

/* TEST_SCENARIO: the rows the removed tools could leave behind. kid-a and kid-b are kept children of drv-1 that use its rules and an open network; kid-n is a kept child of drv-2, and kid-s one of drv-1 on the hosts it chose of its rules. Each of the others is kept out by one reason: kid-c's keep ran out, kid-e was reaped, kid-f was a one-off, kid-g was launched by kid-j, kid-g2's launch names another root, kid-h's launcher has a launch record of its own, kid-i's launcher is a sub-agent, kid-j launched kid-g, kid-k is an Environment's member with no launch, kid-l's launch record names another parent than its launch, kid-m1 already is a sub-agent and kid-m2 already has one. */
const SEED_CHILDREN = `
INSERT INTO invocations (id, driver_agent_id, root_driver_id, owner, expires_at, keep_until, reaped_at) VALUES
  ('kid-a',  'drv-1',  'drv-1',  'owner', now() + interval '1 day', now() + interval '1 day', NULL),
  ('kid-b',  'drv-1',  'drv-1',  'owner', now() + interval '1 day', now() + interval '1 day', NULL),
  ('kid-n',  'drv-2',  'drv-2',  'owner', now() + interval '1 day', now() + interval '1 day', NULL),
  ('kid-s',  'drv-1',  'drv-1',  'owner', now() + interval '1 day', now() + interval '1 day', NULL),
  ('kid-c',  'drv-1',  'drv-1',  'owner', now() + interval '1 day', now() - interval '1 hour', NULL),
  ('kid-e',  'drv-1',  'drv-1',  'owner', now() + interval '1 day', now() + interval '1 day', now()),
  ('kid-f',  'drv-1',  'drv-1',  'owner', now() + interval '1 day', NULL, NULL),
  ('kid-j',  'drv-1',  'drv-1',  'owner', now() + interval '1 day', now() + interval '1 day', NULL),
  ('kid-g',  'kid-j',  'drv-1',  'owner', now() + interval '1 day', now() + interval '1 day', NULL),
  ('kid-g2', 'drv-gx', 'drv-1',  'owner', now() + interval '1 day', now() + interval '1 day', NULL),
  ('kid-h',  'drv-h',  'drv-h',  'owner', now() + interval '1 day', now() + interval '1 day', NULL),
  ('kid-i',  'drv-i',  'drv-i',  'owner', now() + interval '1 day', now() + interval '1 day', NULL),
  ('kid-l',  'drv-1',  'drv-1',  'owner', now() + interval '1 day', now() + interval '1 day', NULL),
  ('kid-m1', 'drv-1',  'drv-1',  'owner', now() + interval '1 day', now() + interval '1 day', NULL),
  ('kid-m2', 'drv-1',  'drv-1',  'owner', now() + interval '1 day', now() + interval '1 day', NULL);

INSERT INTO invocation_runs (id, invocation_id, expires_at) VALUES ('run-a', 'kid-a', now() + interval '1 hour');

INSERT INTO agent_inheritance (agent_id, parent_agent_id, connections_from, egress_from) VALUES
  ('kid-a',  'drv-1',  'parent', 'parent'),
  ('kid-b',  'drv-1',  'parent', 'open'),
  ('kid-n',  'drv-2',  'parent', 'parent'),
  ('kid-s',  'drv-1',  'parent', 'scoped'),
  ('kid-c',  'drv-1',  'parent', 'parent'),
  ('kid-e',  'drv-1',  'parent', 'parent'),
  ('kid-f',  'drv-1',  'parent', 'parent'),
  ('kid-j',  'drv-1',  'parent', 'parent'),
  ('kid-g',  'kid-j',  'parent', 'parent'),
  ('kid-g2', 'drv-gx', 'parent', 'parent'),
  ('kid-h',  'drv-h',  'parent', 'parent'),
  ('drv-h',  'env-h',  'parent', 'parent'),
  ('kid-i',  'drv-i',  'parent', 'parent'),
  ('kid-k',  'drv-1',  'parent', 'parent'),
  ('kid-l',  'drv-lp', 'parent', 'parent'),
  ('kid-m1', 'drv-1',  'parent', 'parent'),
  ('kid-m2', 'drv-1',  'parent', 'parent');

INSERT INTO agent_parents (agent_id, parent_agent_id) VALUES
  ('drv-i', 'top-i'),
  ('sub-s', 'drv-1'),
  ('kid-m1', 'top-m'),
  ('sub-m2', 'kid-m2');

INSERT INTO agent_child_egress_grants (agent_id, granted_by) VALUES
  ('kid-a', 'drv-1'),
  ('kid-n', 'drv-2'),
  ('kid-c', 'drv-1');

INSERT INTO egress_rules (id, agent_id, host, port, method, path_pattern, verdict, decided_by, status, source) VALUES
  ('d1-allow-one',     'drv-1', 'api.one.test',  443,  'GET', '/v1/*', 'allow', 'owner', 'active',  'manual'),
  ('d1-allow-two',     'drv-1', 'api.two.test',  NULL, '*',   '/*',    'allow', 'owner', 'active',  'manual'),
  ('d1-deny-evil',     'drv-1', 'evil.test',     NULL, '*',   '/*',    'deny',  'owner', 'active',  'manual'),
  ('d1-deny-blocked',  'drv-1', 'blocked.test',  443,  '*',   '/*',    'deny',  'owner', 'active',  'manual'),
  ('d1-deny-mixed',    'drv-1', 'mixed.test',    NULL, '*',   '/*',    'deny',  'owner', 'active',  'manual'),
  ('d1-connection',    'drv-1', 'conn.test',     NULL, '*',   '/*',    'allow', 'owner', 'active',  'connection:c1'),
  ('d1-revoked',       'drv-1', 'old.test',      NULL, '*',   '/*',    'allow', 'owner', 'revoked', 'manual'),
  ('d1-platform',      'drv-1', 'env.test',      NULL, '*',   '/*',    'allow', 'owner', 'active',  'platform:environments'),
  ('d2-allow',         'drv-2', 'api.d2.test',   NULL, '*',   '/*',    'allow', 'owner', 'active',  'manual'),
  ('a-driver',         'kid-a', 'a-only.test',   NULL, '*',   '/*',    'allow', 'drv-1', 'active',  'driver'),
  ('a-driver-blocked', 'kid-a', 'blocked.test',  443,  '*',   '/*',    'allow', 'drv-1', 'active',  'driver'),
  ('a-manual-two',     'kid-a', 'api.two.test',  NULL, '*',   '/*',    'allow', 'owner', 'active',  'manual'),
  ('a-manual-mixed',   'kid-a', 'mixed.test',    NULL, '*',   '/*',    'allow', 'owner', 'active',  'manual'),
  ('a-revoked-one',    'kid-a', 'api.one.test',  443,  'GET', '/v1/*', 'allow', 'owner', 'revoked', 'manual'),
  ('b-driver',         'kid-b', 'b-only.test',   NULL, '*',   '/*',    'allow', 'drv-1', 'active',  'driver'),
  ('b-manual',         'kid-b', 'b-own.test',    NULL, '*',   '/*',    'allow', 'owner', 'active',  'manual'),
  ('b-revoked',        'kid-b', 'b-gone.test',   NULL, '*',   '/*',    'allow', 'owner', 'revoked', 'manual'),
  ('n-manual',         'kid-n', 'n-own.test',    NULL, '*',   '/*',    'allow', 'owner', 'active',  'manual'),
  ('s-manual',         'kid-s', 's-own.test',    NULL, '*',   '/*',    'deny',  'owner', 'active',  'manual'),
  ('n-driver',         'kid-n', 'n-only.test',   NULL, '*',   '/*',    'allow', 'drv-2', 'active',  'driver'),
  ('s-inherited',      'kid-s', 'api.one.test',  443,  'GET', '/v1/*', 'allow', 'drv-1', 'active',  'inherited'),
  ('s-driver',         'kid-s', 's-only.test',   NULL, '*',   '/*',    'allow', 'drv-1', 'active',  'driver');

INSERT INTO egress_rules (id, agent_id, host, port, method, path_pattern, verdict, decided_by, status, source)
SELECT id || '-driver', id, id || '.test', NULL, '*', '/*', 'allow', 'drv-1', 'active', 'driver'
FROM unnest(ARRAY[${inList(NOT_CONVERTED)}]) AS id;

INSERT INTO api_keys (id, owner_sub, name, hash, scopes, sub_agent_scopes, agent_id, holds_roles) VALUES
  ('key-mixed', 'owner', 'mixed', 'h-mixed', '{invocations:read,agents:read,invocations:manage}', '{invocations:manage,spend:read}', NULL, false),
  ('key-plain', 'owner', 'plain', 'h-plain', '{agents:read,spend:read}', '{agents:read}', NULL, false),
  ('key-null-sub', 'owner', 'null-sub', 'h-null-sub', '{invocations:read,agents:read}', NULL, NULL, false),
  ('key-only', 'owner', 'only', 'h-only', '{invocations:manage,invocations:manage}', '{invocations:read}', 'drv-1', false),
  ('key-roles', 'owner', 'roles', 'h-roles', '{}', NULL, 'drv-1', true);

INSERT INTO attention_state (user_sub, item_kind, item_id, dismissed_at) VALUES
  ('user-1', 'owner-question', 'q-1', now()),
  ('user-2', 'owner-question', 'q-2', now()),
  ('user-1', 'approval', 'x-1', now());
`;

/* TEST_SCENARIO: the Environments, each the Agent row the controller keeps, with environment_of and link_from naming its Agent. agent-a and agent-b are top-level Agents of the owner. env-e1 used agent-a's rules and held its own besides them; env-e1b is the same for agent-b, which holds a rule under the very request of env-e1b's platform rule; env-e2 has no launch record, which counted as using its Agent's rules; env-e3 was on an open network with rules agent-a worded for it and one the owner approved; env-e4 took copies on the hosts it chose. Each of the others is kept out by one reason: env-e5's Agent sub-s is a sub-agent, env-e6's Agent kid-n becomes one in this same migration (env-e6 has no launch record, since a launch record naming kid-n as its launcher would keep kid-n from being converted), env-e7's Agent belongs to another owner, env-e8's Agent kid-f is a one-off child with a machine link of its own, and env-e9 already is sub-e9's parent. */
const SEED_ENVIRONMENTS = `
INSERT INTO control.agents (id, owner_sub, environment_of, link_from, image, cpu_limit, memory_limit) VALUES
  ('agent-a', 'owner',        NULL,      NULL,    'img', '1', '1Gi'),
  ('agent-b', 'owner',        NULL,      NULL,    'img', '1', '1Gi'),
  ('agent-x', 'someone-else', NULL,      NULL,    'img', '1', '1Gi'),
  ('sub-s',   'owner',        NULL,      NULL,    'img', '1', '1Gi'),
  ('kid-n',   'owner',        NULL,      NULL,    'img', '1', '1Gi'),
  ('kid-f',   'owner',        NULL,      'drv-1', 'img', '1', '1Gi'),
  ('env-e1',  'owner',        'agent-a', 'agent-a', 'img', '1', '1Gi'),
  ('env-e1b', 'owner',        'agent-b', 'agent-b', 'img', '1', '1Gi'),
  ('env-e2',  'owner',        'agent-a', 'agent-a', 'img', '1', '1Gi'),
  ('env-e3',  'owner',        'agent-a', 'agent-a', 'img', '1', '1Gi'),
  ('env-e4',  'owner',        'agent-a', 'agent-a', 'img', '1', '1Gi'),
  ('env-e5',  'owner',        'sub-s',   'sub-s',   'img', '1', '1Gi'),
  ('env-e6',  'owner',        'kid-n',   'kid-n',   'img', '1', '1Gi'),
  ('env-e7',  'owner',        'agent-x', 'agent-x', 'img', '1', '1Gi'),
  ('env-e8',  'owner',        'kid-f',   'kid-f',   'img', '1', '1Gi'),
  ('env-e9',  'owner',        'agent-a', 'agent-a', 'img', '1', '1Gi');

INSERT INTO agent_inheritance (agent_id, parent_agent_id, connections_from, egress_from) VALUES
  ('env-e1',  'agent-a', 'parent', 'parent'),
  ('env-e1b', 'agent-b', 'parent', 'parent'),
  ('env-e3',  'agent-a', 'parent', 'open'),
  ('env-e4',  'agent-a', 'parent', 'scoped'),
  ('env-e5',  'sub-s',   'parent', 'parent'),
  ('env-e7',  'agent-x', 'parent', 'parent'),
  ('env-e8',  'kid-f',   'parent', 'parent'),
  ('env-e9',  'agent-a', 'parent', 'parent');

INSERT INTO agent_parents (agent_id, parent_agent_id) VALUES
  ('sub-e9', 'env-e9');

INSERT INTO egress_rules (id, agent_id, host, port, method, path_pattern, verdict, decided_by, status, source) VALUES
  ('ea-allow',         'agent-a', 'api.a.test',    443,  'GET', '/v1/*', 'allow', 'owner',   'active',  'manual'),
  ('ea-deny',          'agent-a', 'evil-a.test',   NULL, '*',   '/*',    'deny',  'owner',   'active',  'manual'),
  ('ea-connection',    'agent-a', 'conn-a.test',   NULL, '*',   '/*',    'allow', 'owner',   'active',  'connection:c2'),
  ('ea-revoked',       'agent-a', 'old-a.test',    NULL, '*',   '/*',    'allow', 'owner',   'revoked', 'manual'),
  ('ea-platform',      'agent-a', 'env-a.test',    NULL, '*',   '/*',    'allow', 'owner',   'active',  'platform:environments'),
  ('eb-allow',         'agent-b', 'api.b.test',    NULL, '*',   '/*',    'allow', 'owner',   'active',  'manual'),
  ('eb-clash',         'agent-b', 'env-e1b.test',  NULL, '*',   '/*',    'allow', 'owner',   'active',  'manual'),
  ('eb-platform',      'agent-b', 'env-b.test',    NULL, '*',   '/*',    'allow', 'owner',   'active',  'platform:environments'),
  ('e1-manual',        'env-e1',  'e1-own.test',   NULL, '*',   '/*',    'allow', 'owner',   'active',  'manual'),
  ('e1-manual-evil',   'env-e1',  'evil-a.test',   NULL, '*',   '/*',    'allow', 'owner',   'active',  'manual'),
  ('e1-platform',      'env-e1',  'env-e1.test',   NULL, '*',   '/*',    'allow', 'owner',   'active',  'platform:environments'),
  ('e1b-manual',       'env-e1b', 'e1b-own.test',  NULL, '*',   '/*',    'allow', 'owner',   'active',  'manual'),
  ('e1b-platform',     'env-e1b', 'env-e1b.test',  NULL, '*',   '/*',    'allow', 'owner',   'active',  'platform:environments'),
  ('e2-manual',        'env-e2',  'e2-own.test',   NULL, '*',   '/*',    'allow', 'owner',   'active',  'manual'),
  ('e2-platform',      'env-e2',  'env-e2.test',   NULL, '*',   '/*',    'allow', 'owner',   'active',  'platform:environments'),
  ('e3-driver',        'env-e3',  'e3-only.test',  NULL, '*',   '/*',    'allow', 'agent-a', 'active',  'driver'),
  ('e3-driver-deny',   'env-e3',  'e3-not.test',   NULL, '*',   '/*',    'deny',  'agent-a', 'active',  'driver'),
  ('e3-inbox',         'env-e3',  'e3-asked.test', NULL, '*',   '/*',    'allow', 'owner',   'active',  'inbox'),
  ('e4-inherited-one', 'env-e4',  'api.a.test',    443,  'GET', '/v1/*', 'allow', 'agent-a', 'active',  'inherited'),
  ('e4-inherited-two', 'env-e4',  'evil-a.test',   NULL, '*',   '/*',    'deny',  'agent-a', 'active',  'inherited'),
  ('e5-manual',        'env-e5',  'e5-own.test',   NULL, '*',   '/*',    'allow', 'owner',   'active',  'manual'),
  ('e5-driver',        'env-e5',  'e5-only.test',  NULL, '*',   '/*',    'allow', 'sub-s',   'active',  'driver'),
  ('e6-manual',        'env-e6',  'e6-own.test',   NULL, '*',   '/*',    'allow', 'owner',   'active',  'manual'),
  ('e7-manual',        'env-e7',  'e7-own.test',   NULL, '*',   '/*',    'allow', 'owner',   'active',  'manual'),
  ('e8-manual',        'env-e8',  'e8-own.test',   NULL, '*',   '/*',    'allow', 'owner',   'active',  'manual'),
  ('e9-manual',        'env-e9',  'e9-own.test',   NULL, '*',   '/*',    'allow', 'owner',   'active',  'manual');
`;

/* TEST_SCENARIO: requests waiting for the owner. ap-for-agent asks for a rule an Agent worded for its child, ap-wider for one wider than its launcher held; ap-resolved asked the same and was decided; ap-plain is an Environment's own request; ap-authz is a held connection that names a child. */
/* TEST_SCENARIO: Slack Connections held by sub-agents. sub-s, a sub-agent before the migration, holds the Slack Account, known by its template alone, a header-only bot token on slack.com, a signed connection on a host under slack.com, an MCP server on mcp.slack.com, and three that reach no Slack host: a weather key, one that sends its credential to notslack.com and only allows slack.com, and one whose stored contributions are no list. kid-a, a child converted here, and env-e1, an Environment that becomes a sub-agent here, each hold one Slack Connection their launcher gave them. drv-1 and agent-x are Agents with no parent, and env-e5 an Environment left without one: each holds a Slack Connection that stays. The rule each grant brought is seeded beside it on sub-s and agent-x. */
const SEED_SLACK = `
INSERT INTO connections (id, owner, template_id, name, inputs, auth, contributions) VALUES
  ('conn-slack',     'owner',        'slack',         'Slack',     '{}', '{"kind":"none"}', '[]'),
  ('conn-slack-x',   'someone-else', 'slack',         'Slack',     '{}', '{"kind":"none"}', '[]'),
  ('conn-slack-bot', 'owner',        'custom-header', 'Slack bot', '{}', '{"kind":"none"}', '[{"kind":"egress-inject","host":"Slack.com:443","headerName":"Authorization","valueFormat":"Bearer {value}"}]'),
  ('conn-slack-sig', 'owner',        'custom-header', 'Slack sig', '{}', '{"kind":"none"}', '[{"kind":"egress-sign","host":"files.slack.com","region":"r","service":"s"}]'),
  ('conn-slack-mcp', 'owner',        'custom-mcp',    'Slack mcp', '{}', '{"kind":"none"}', '[{"kind":"mcp-entry","name":"s","url":"https://user@MCP.Slack.com:8443/mcp?x=1"}]'),
  ('conn-weather',   'owner',        'custom-header', 'Weather',   '{}', '{"kind":"none"}', '[{"kind":"egress-inject","host":"api.weather.test","headerName":"X-Key","valueFormat":"{value}"}]'),
  ('conn-lookalike', 'owner',        'custom-header', 'Lookalike', '{}', '{"kind":"none"}', '[{"kind":"egress-inject","host":"notslack.com","headerName":"X-Key","valueFormat":"{value}"},{"kind":"egress-allow","host":"slack.com"},{"kind":"mcp-entry","name":"m","url":"https://slack.com.example.test/mcp"}]'),
  ('conn-odd',       'owner',        'custom-header', 'Odd',       '{}', '{"kind":"none"}', '{"kind":"egress-inject","host":"slack.com"}');

INSERT INTO connection_grants (connection_id, agent_id) VALUES
  ('conn-slack',     'sub-s'),
  ('conn-slack-bot', 'sub-s'),
  ('conn-slack-sig', 'sub-s'),
  ('conn-slack-mcp', 'sub-s'),
  ('conn-weather',   'sub-s'),
  ('conn-lookalike', 'sub-s'),
  ('conn-odd',       'sub-s'),
  ('conn-slack',     'kid-a'),
  ('conn-slack-bot', 'env-e1'),
  ('conn-slack',     'drv-1'),
  ('conn-slack-x',   'agent-x'),
  ('conn-slack',     'env-e5');

INSERT INTO egress_rules (id, agent_id, host, port, method, path_pattern, verdict, decided_by, status, source) VALUES
  ('s-slack-bot-rule', 'sub-s',   'slack.com',        NULL, '*', '/*', 'allow', 'owner', 'active', 'connection:conn-slack-bot'),
  ('s-weather-rule',   'sub-s',   'api.weather.test', NULL, '*', '/*', 'allow', 'owner', 'active', 'connection:conn-weather'),
  ('x-slack-rule',     'agent-x', 'mcp.slack.com',    NULL, '*', '/*', 'allow', 'owner', 'active', 'connection:conn-slack-x');
`;
const SLACK_GRANTS_GONE = [
  "conn-slack sub-s",
  "conn-slack-bot sub-s",
  "conn-slack-sig sub-s",
  "conn-slack-mcp sub-s",
  "conn-slack kid-a",
  "conn-slack-bot env-e1",
];
const SLACK_RULES_GONE = ["s-slack-bot-rule"];

const SEED_APPROVALS = `
INSERT INTO pending_approvals (id, type, agent_id, owner_sub, payload, expires_at, status, resolved_at, verdict, decided_by) VALUES
  ('ap-for-agent', 'egress_proposal', 'drv-1',  'owner', '{"host": "for.test", "forAgentId": "kid-a", "forAgentName": "kid"}', now() + interval '1 hour', 'pending',  NULL,  NULL,    NULL),
  ('ap-wider',     'egress_proposal', 'drv-1',  'owner', '{"host": "wide.test", "widerThanDriver": true}',                  now() + interval '1 hour', 'pending',  NULL,  NULL,    NULL),
  ('ap-resolved',  'egress_proposal', 'drv-1',  'owner', '{"host": "done.test", "forAgentId": "kid-a"}',                     now() + interval '1 hour', 'resolved', now(), 'allow', 'owner'),
  ('ap-plain',     'egress_proposal', 'env-e1', 'owner', '{"host": "plain.test", "viaEnvironment": "env-e1"}',               now() + interval '1 hour', 'pending',  NULL,  NULL,    NULL),
  ('ap-authz',     'ext_authz',       'drv-1',  'owner', '{"host": "authz.test", "forAgentId": "kid-a"}',                    now() + interval '1 hour', 'pending',  NULL,  NULL,    NULL);
`;

const before = {
  applied: 0,
  tablesStand: false,
};
let seeded: Snapshot;
let seededIds: Set<string>;
let aRulesBefore: string;
let pairsBefore: string[];
let failure: unknown;
let afterFailure: Snapshot;
let appliedAfterFailure = 0;
let tablesAfterFailure = false;
let after: Snapshot;

const FOUR_TABLES = [
  "invocations",
  "invocation_runs",
  "agent_inheritance",
  "agent_child_egress_grants",
];
const allStand = async (): Promise<boolean> =>
  (await Promise.all(FOUR_TABLES.map(exists))).every(Boolean);

beforeAll(async () => {
  database = await freshDatabase({ migrated: false });
  client = createDb(database.url, { poolMax: 2 }).sql;

  const upToBefore = migrationsUpTo(LAST_BEFORE);
  const upToThis = migrationsUpTo(LAST_BEFORE + 1);
  try {
    await migrate(upToBefore);
    before.applied = await applied();
    before.tablesStand = await allStand();

    await client.unsafe(SEED_CHILDREN);
    await client.unsafe(SEED_ENVIRONMENTS);
    await client.unsafe(SEED_APPROVALS);
    await client.unsafe(SEED_SLACK);
    seeded = await snapshot();
    seededIds = new Set(
      (
        await client.unsafe<{ id: string }[]>(`SELECT id FROM egress_rules`)
      ).map((r) => r.id),
    );
    aRulesBefore = await ruleRows("kid-a");
    pairsBefore = await pairs();

    /* UNIT_BOUNDARY_DESCRIPTION: the migration fails at its last statement, the drop of invocations, through an event trigger the test adds for this run alone. Every row the migration had changed before it is as seeded, every table it had dropped before it stands, and the migration is not recorded as applied. */
    await client.unsafe(`
      CREATE FUNCTION remove_invocations_test_refuse() RETURNS event_trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_event_trigger_dropped_objects() WHERE object_type = 'table' AND object_identity = 'public.invocations') THEN
          RAISE EXCEPTION 'remove-invocations test: refused on purpose';
        END IF;
      END $$;
      CREATE EVENT TRIGGER remove_invocations_test_refuse ON sql_drop
        EXECUTE FUNCTION remove_invocations_test_refuse();
    `);
    failure = await migrate(upToThis).then(
      () => undefined,
      (err: unknown) => err,
    );
    await client.unsafe(`
      DROP EVENT TRIGGER remove_invocations_test_refuse;
      DROP FUNCTION remove_invocations_test_refuse();
    `);
    afterFailure = await snapshot();
    appliedAfterFailure = await applied();
    tablesAfterFailure = await allStand();

    await migrate(upToThis);
    after = await snapshot();
  } finally {
    rmSync(upToBefore, { recursive: true, force: true });
    rmSync(upToThis, { recursive: true, force: true });
  }
});

afterAll(async () => {
  await client?.end({ timeout: 5 });
  await database?.drop();
});

describe("the migration that removes Invocations", () => {
  it("the database stands at the migration before, with the four tables", () => {
    expect(before.applied).toBe(LAST_BEFORE + 1);
    expect(before.tablesStand).toBe(true);
  });

  it("a run that fails at its end is refused", () => {
    const causes: string[] = [];
    for (let e = failure; e instanceof Error; e = e.cause)
      causes.push(e.message);
    expect(causes.join("\n")).toContain(
      "remove-invocations test: refused on purpose",
    );
  });

  it("a failed run changes no row and drops no table", () => {
    expect(afterFailure).toEqual(seeded);
    expect(tablesAfterFailure).toBe(true);
  });

  it("a failed run is not recorded as applied", () => {
    expect(appliedAfterFailure).toBe(LAST_BEFORE + 1);
  });

  it("the migration is recorded as applied once", async () => {
    expect(await applied()).toBe(LAST_BEFORE + 2);
  });

  it("each kept child an Agent launched itself, and each Environment of an Agent that is no sub-agent, is recorded under it, and no other", async () => {
    expect(await pairs()).toEqual([
      "drv-i<top-i",
      "env-e1<agent-a",
      "env-e1b<agent-b",
      "env-e2<agent-a",
      "env-e3<agent-a",
      "env-e4<agent-a",
      "kid-a<drv-1",
      "kid-b<drv-1",
      "kid-m1<top-m",
      "kid-n<drv-2",
      "kid-s<drv-1",
      "sub-e9<env-e9",
      "sub-m2<kid-m2",
      "sub-s<drv-1",
    ]);
  });

  it("the sub-agents recorded before stay as they were", () => {
    const rows = after.parents.split("\n");
    for (const row of seeded.parents.split("\n")) expect(rows).toContain(row);
  });

  it("the launch records go, with their table", async () => {
    expect(seeded.inheritance).toContain('"kid-a"');
    expect(seeded.inheritance).toContain('"env-e1"');
    expect(after.inheritance).toBeNull();
    expect(await exists("agent_inheritance")).toBe(false);
  });

  it("the network grants go, with their table", async () => {
    expect(seeded.grants).toContain('"kid-a"');
    expect(seeded.grants).toContain('"kid-c"');
    expect(after.grants).toBeNull();
    expect(await exists("agent_child_egress_grants")).toBe(false);
  });

  it("a child that used its launcher's rules holds exactly a copy of the active ones, denies with allows", async () => {
    const aRules = await ruleRows("kid-a");
    expect(aRules, `${aRulesBefore}\n  -->`).toBe(
      [
        "api.one.test 443 GET /v1/* allow active inherited by drv-1",
        "api.two.test - * /* allow active inherited by drv-1",
        "blocked.test 443 * /* deny active inherited by drv-1",
        "conn.test - * /* allow active inherited by drv-1",
        "evil.test - * /* deny active inherited by drv-1",
        "mixed.test - * /* deny active inherited by drv-1",
      ].join("\n"),
    );
  });

  it("a rule the launcher worded for its child goes", async () => {
    expect(
      await lines(
        `SELECT id AS line FROM egress_rules WHERE agent_id IN (${inList([...CONVERTED, ...ENV_CHANGED])}) AND source = 'driver'`,
      ),
    ).toBe("");
  });

  it("a revoked rule and a platform rule of the launcher are not copied", async () => {
    const aRules = await ruleRows("kid-a");
    expect(aRules).not.toContain("old.test");
    expect(aRules).not.toContain("env.test");
  });

  it("the launcher's deny wins over an allow the child held for the same request", async () => {
    const aRules = (await ruleRows("kid-a")).split("\n");
    expect(aRules.filter((r) => r.startsWith("mixed.test "))).toEqual([
      "mixed.test - * /* deny active inherited by drv-1",
    ]);
  });

  it("a rule the child held under the same request as its launcher's is replaced by one copy", async () => {
    const aRules = (await ruleRows("kid-a")).split("\n");
    expect(aRules.filter((r) => r.startsWith("api.two.test "))).toEqual([
      "api.two.test - * /* allow active inherited by drv-1",
    ]);
  });

  it("the own rules of a child that used its launcher's rules go, revoked ones too", async () => {
    expect(
      await lines(
        `SELECT id AS line FROM egress_rules WHERE id IN (${inList(OWN_GONE)})`,
      ),
    ).toBe("");
  });

  /* UNIT_BOUNDARY_DESCRIPTION: every converted child that used its launcher's rules, read in one query each way: no rule it holds is other than an active copy, under the launcher's name, of an active rule of its launcher that is not the platform's, and no such rule of its launcher lacks its copy. */
  it("a converted child that used its launcher's rules holds those rules' copies and nothing else", async () => {
    const following = FOLLOWING.map(([c, p]) => `('${c}', '${p}')`).join(", ");
    const strays = await lines(
      `SELECT r.agent_id || ' ' || r.id AS line FROM egress_rules r JOIN (VALUES ${following}) AS f(child, parent) ON r.agent_id = f.child
       WHERE NOT (r.source = 'inherited' AND r.status = 'active' AND r.decided_by = f.parent AND EXISTS (
         SELECT 1 FROM egress_rules p WHERE p.agent_id = f.parent AND p.status = 'active' AND p.source <> 'platform:environments'
           AND p.host = r.host AND coalesce(p.port, 0) = coalesce(r.port, 0) AND p.method = r.method
           AND p.path_pattern = r.path_pattern AND p.verdict = r.verdict))
       UNION ALL
       SELECT f.child || ' lacks ' || p.id AS line FROM egress_rules p JOIN (VALUES ${following}) AS f(child, parent) ON p.agent_id = f.parent
       WHERE p.status = 'active' AND p.source <> 'platform:environments' AND NOT EXISTS (
         SELECT 1 FROM egress_rules r WHERE r.agent_id = f.child AND r.source = 'inherited' AND r.status = 'active'
           AND r.host = p.host AND coalesce(r.port, 0) = coalesce(p.port, 0) AND r.method = p.method
           AND r.path_pattern = p.path_pattern AND r.verdict = p.verdict)
       ORDER BY 1`,
    );
    expect(strays).toBe("");
  });

  it("the own rules of a child with rules of its own stay byte for byte, but for those its launcher worded", async () => {
    const ownKept = await lines(
      `SELECT to_jsonb(r)::text AS line FROM egress_rules r WHERE id IN (${inList(OWN_KEPT)}) ORDER BY id`,
    );
    expect(ownKept).toBe(
      seeded.allRules
        .split("\n")
        .filter((row) => OWN_KEPT.some((id) => row.includes(`"id": "${id}"`)))
        .join("\n"),
    );
  });

  it("every copy is a new rule with an id of its own", async () => {
    const copies = await client.unsafe<{ id: string }[]>(
      `SELECT id FROM egress_rules WHERE source = 'inherited' AND id NOT IN (${inList(SEEDED_INHERITED)})`,
    );
    expect(copies).toHaveLength(14);
    expect(new Set(copies.map((c) => c.id)).size).toBe(copies.length);
    expect(copies.filter((c) => seededIds.has(c.id))).toEqual([]);
  });

  it("a child on an open network gets no copy, and its own rules stay", async () => {
    expect(await ruleRows("kid-b")).toBe(
      [
        "b-gone.test - * /* allow revoked manual by owner",
        "b-own.test - * /* allow active manual by owner",
      ].join("\n"),
    );
  });

  it("a child's copy comes from its own launcher alone", async () => {
    expect(await ruleRows("kid-n")).toBe(
      "api.d2.test - * /* allow active inherited by drv-2",
    );
  });

  it("a child on the hosts it chose of its launcher's rules keeps the copy it took and its own, and gets no other", async () => {
    expect(await ruleRows("kid-s")).toBe(
      [
        "api.one.test 443 GET /v1/* allow active inherited by drv-1",
        "s-own.test - * /* deny active manual by owner",
      ].join("\n"),
    );
  });

  it("no rule of a child that is not converted, of an Environment left out or on hosts it chose, nor of a launcher, changes", () => {
    expect(after.rulesOfOthers).toBe(seeded.rulesOfOthers);
  });

  it.each(NOT_CONVERTED)("%s is not converted", async (id) => {
    const own = (await pairs()).filter((row) => row.startsWith(`${id}<`));
    for (const row of own) expect(pairsBefore).toContain(row);
    expect(await ruleRows(id)).toBe(
      `${id}.test - * /* allow active driver by drv-1`,
    );
  });

  it("an Environment that used its Agent's rules holds exactly a copy of the active ones that are not the platform's, denies with allows, and its own platform rule", async () => {
    expect(await ruleRows("env-e1")).toBe(
      [
        "api.a.test 443 GET /v1/* allow active inherited by agent-a",
        "conn-a.test - * /* allow active inherited by agent-a",
        "env-e1.test - * /* allow active platform:environments by owner",
        "evil-a.test - * /* deny active inherited by agent-a",
      ].join("\n"),
    );
  });

  it("an Environment's own rules go, but for its platform rule, which stays byte for byte", async () => {
    expect(
      await lines(
        `SELECT id AS line FROM egress_rules WHERE id IN (${inList(ENV_OWN_GONE)})`,
      ),
    ).toBe("");
    const platform = await lines(
      `SELECT to_jsonb(r)::text AS line FROM egress_rules r WHERE id IN (${inList(ENV_PLATFORM)}) ORDER BY id`,
    );
    expect(platform).toBe(
      seeded.allRules
        .split("\n")
        .filter((row) =>
          ENV_PLATFORM.some((id) => row.includes(`"id": "${id}"`)),
        )
        .join("\n"),
    );
  });

  it("an Environment gets no copy of its Agent's revoked rule nor of its Agent's platform rule", async () => {
    const e1 = await ruleRows("env-e1");
    expect(e1).not.toContain("old-a.test");
    expect(e1).not.toContain("env-a.test");
  });

  it("an Agent's rule under the request of its Environment's own platform rule is not copied, and the Environment holds that request once", async () => {
    expect(await ruleRows("env-e1b")).toBe(
      [
        "api.b.test - * /* allow active inherited by agent-b",
        "env-e1b.test - * /* allow active platform:environments by owner",
      ].join("\n"),
    );
  });

  it("an Environment with no launch record used its Agent's rules", async () => {
    expect(await ruleRows("env-e2")).toBe(
      [
        "api.a.test 443 GET /v1/* allow active inherited by agent-a",
        "conn-a.test - * /* allow active inherited by agent-a",
        "env-e2.test - * /* allow active platform:environments by owner",
        "evil-a.test - * /* deny active inherited by agent-a",
      ].join("\n"),
    );
  });

  /* UNIT_BOUNDARY_DESCRIPTION: every Environment that used its Agent's rules, read in one query each way: no rule it holds is other than its own platform rule or an active copy, under its Agent's name, of an active rule of its Agent that is not the platform's, and no such rule of its Agent lacks its copy unless the Environment's own platform rule holds that request. */
  it("an Environment that used its Agent's rules holds those rules' copies, its platform rule and nothing else", async () => {
    const following = ENV_FOLLOWING.map(([c, p]) => `('${c}', '${p}')`).join(
      ", ",
    );
    const strays = await lines(
      `SELECT r.agent_id || ' ' || r.id AS line FROM egress_rules r JOIN (VALUES ${following}) AS f(child, parent) ON r.agent_id = f.child
       WHERE NOT (r.id IN (${inList(ENV_PLATFORM)}))
         AND NOT (r.source = 'inherited' AND r.status = 'active' AND r.decided_by = f.parent AND EXISTS (
         SELECT 1 FROM egress_rules p WHERE p.agent_id = f.parent AND p.status = 'active' AND p.source <> 'platform:environments'
           AND p.host = r.host AND coalesce(p.port, 0) = coalesce(r.port, 0) AND p.method = r.method
           AND p.path_pattern = r.path_pattern AND p.verdict = r.verdict))
       UNION ALL
       SELECT f.child || ' lacks ' || p.id AS line FROM egress_rules p JOIN (VALUES ${following}) AS f(child, parent) ON p.agent_id = f.parent
       WHERE p.status = 'active' AND p.source <> 'platform:environments' AND NOT EXISTS (
         SELECT 1 FROM egress_rules r WHERE r.agent_id = f.child AND r.status = 'active'
           AND r.host = p.host AND coalesce(r.port, 0) = coalesce(p.port, 0) AND r.method = p.method
           AND r.path_pattern = p.path_pattern
           AND ((r.source = 'inherited' AND r.verdict = p.verdict) OR r.id IN (${inList(ENV_PLATFORM)})))
       ORDER BY 1`,
    );
    expect(strays).toBe("");
  });

  it("an Environment on an open network loses the rules its Agent worded for it, keeps the one the owner approved, and gets no copy", async () => {
    expect(await ruleRows("env-e3")).toBe(
      "e3-asked.test - * /* allow active inbox by owner",
    );
    expect(
      await lines(
        `SELECT to_jsonb(r)::text AS line FROM egress_rules r WHERE id = 'e3-inbox'`,
      ),
    ).toBe(
      seeded.allRules
        .split("\n")
        .filter((row) => row.includes(`"id": "e3-inbox"`))
        .join("\n"),
    );
  });

  it("an Environment on the hosts it chose keeps its copies byte for byte, and gets no other", async () => {
    const e4 = (agentRows: string): string =>
      agentRows
        .split("\n")
        .filter((row) => row.includes(`"agent_id": "env-e4"`))
        .join("\n");
    expect(e4(after.allRules)).toBe(e4(seeded.allRules));
    expect(e4(after.allRules).split("\n")).toHaveLength(2);
  });

  it.each(ENV_LEFT_OUT)(
    "%s gets no parent, and its rules stay byte for byte",
    async (id) => {
      expect((await pairs()).filter((row) => row.startsWith(`${id}<`))).toEqual(
        [],
      );
      const own = (rows: string): string =>
        rows
          .split("\n")
          .filter((row) => row.includes(`"agent_id": "${id}"`))
          .join("\n");
      expect(own(after.allRules)).not.toBe("");
      expect(own(after.allRules)).toBe(own(seeded.allRules));
    },
  );

  it("a request about a rule an Agent worded for its child goes, and no other request does", async () => {
    expect(
      await lines(
        `SELECT id AS line FROM pending_approvals ORDER BY id COLLATE "C"`,
      ),
    ).toBe(["ap-authz", "ap-plain", "ap-resolved"].join("\n"));
    expect(after.approvals).toBe(
      seeded.approvals
        .split("\n")
        .filter((row) => !/"id": "ap-(for-agent|wider)"/.test(row))
        .join("\n"),
    );
  });

  it("no sub-agent keeps a Slack Connection, whatever its template, and every other grant stays", () => {
    const before = seeded.connectionGrants.split("\n");
    expect(before).toEqual(expect.arrayContaining(SLACK_GRANTS_GONE));
    expect(after.connectionGrants.split("\n")).toEqual(
      before.filter((g) => !SLACK_GRANTS_GONE.includes(g)),
    );
  });

  it("an Agent with no parent keeps its Slack Connection", () => {
    for (const kept of [
      "conn-slack drv-1",
      "conn-slack-x agent-x",
      "conn-slack env-e5",
    ])
      expect(after.connectionGrants.split("\n")).toContain(kept);
  });

  it("the rule a removed Slack grant brought goes, and the rules of the grants that stay do not", async () => {
    expect(seededIds.has("s-slack-bot-rule")).toBe(true);
    expect(
      await lines(
        `SELECT id AS line FROM egress_rules WHERE id IN ('s-slack-bot-rule', 's-weather-rule', 'x-slack-rule') ORDER BY id`,
      ),
    ).toBe("s-weather-rule\nx-slack-rule");
  });

  it("the gateway of each Agent that lost a Slack grant is told, and no other Agent's", () => {
    const changed = (snap: Snapshot) =>
      new Map(
        snap.generations
          .split("\n")
          .map((l) => l.split(" ") as [string, string]),
      );
    const was = changed(seeded);
    const now = changed(after);
    const moved = [...now]
      .filter(([id, g]) => was.get(id) !== g)
      .map(([id]) => id);
    expect(moved.sort()).toEqual(["env-e1", "sub-s"]);
  });

  it("the two permission names leave stored keys, and nothing else does", async () => {
    expect(
      await lines(
        `SELECT id || ' ' || scopes::text || ' ' || coalesce(sub_agent_scopes::text, 'NULL') AS line FROM api_keys ORDER BY id`,
      ),
    ).toBe(
      [
        "key-mixed {agents:read} {spend:read}",
        "key-null-sub {agents:read} NULL",
        "key-only {} {}",
        "key-plain {agents:read,spend:read} {agents:read}",
        "key-roles {} NULL",
      ].join("\n"),
    );
  });

  it("a key without those names stays byte for byte, and no other column of a key changes", () => {
    const keyRest = (s: string): string =>
      s
        .split("\n")
        .map((row) => {
          const rest = JSON.parse(row) as Record<string, unknown>;
          delete rest.scopes;
          delete rest.sub_agent_scopes;
          return JSON.stringify(rest);
        })
        .join("\n");
    const untouched = (s: string): string =>
      s
        .split("\n")
        .filter((row) => /"id": "key-(plain|roles)"/.test(row))
        .join("\n");
    expect(untouched(after.keys)).toBe(untouched(seeded.keys));
    expect(keyRest(after.keys)).toBe(keyRest(seeded.keys));
  });

  it("the dismissed home feed questions go, and nothing else dismissed does", async () => {
    expect(
      await lines(
        `SELECT user_sub || ' ' || item_kind || ' ' || item_id AS line FROM attention_state ORDER BY 1`,
      ),
    ).toBe("user-1 approval x-1");
  });

  it("the four tables are dropped", async () => {
    for (const table of FOUR_TABLES) expect(await exists(table)).toBe(false);
  });

  it("only the four tables and their indexes go, and nothing is added", () => {
    const seededRelations = seeded.relations.split("\n");
    const afterRelations = after.relations.split("\n");
    const gone = seededRelations.filter((r) => !afterRelations.includes(r));
    const added = afterRelations.filter((r) => !seededRelations.includes(r));
    expect(added).toEqual([]);
    expect(
      gone.filter(
        (r) =>
          !/^public\.(invocations|invocation_runs|agent_inheritance|agent_child_egress_grants)(_[a-z_]+)?:[ri]$/.test(
            r,
          ),
      ),
    ).toEqual([]);
    for (const table of FOUR_TABLES)
      expect(gone).toContain(`public.${table}:r`);
    expect(gone.length).toBeGreaterThan(FOUR_TABLES.length);
  });

  it("no trigger is added or dropped", () => {
    expect(after.triggers).toBe(seeded.triggers);
  });

  it("no other table's rows change, the Agents' own included", () => {
    expect(after.otherTables).toContain("control.agents ");
    expect(after.otherTables).toBe(seeded.otherTables);
  });

  it("the migration's working tables are gone with its transaction", async () => {
    expect(
      await lines(
        `SELECT relname AS line FROM pg_class WHERE relname IN ('kept_children', 'kept_environments', 'sub_agent_slack_grants')`,
      ),
    ).toBe("");
  });
});
