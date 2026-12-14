// TEST_OVERVIEW: how the connections made from a GitHub account become grants of the account itself, decided before anything is written. The one property that matters is that no Agent ends with more than it had: its new grant carries exactly the scope of one connection it already held. Each case of the conversion is pinned here against that property, and so is the property itself over every case at once.
import type { Connection, GrantScope } from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  type ChildGrant,
  childGrantScope,
  planChildConversion,
} from "../../modules/connections/domain/github-child-conversion.js";

const signInChild = (
  id: string,
  reach:
    | "full"
    | "none"
    | { repositoryIds: number[]; permissions?: Record<string, string> },
): Connection =>
  ({
    id,
    ownerId: "owner",
    templateId: "github",
    name: id,
    inputs: {},
    parentId: "conn-signin",
    contributions: [],
    auth: {
      kind: "oauth",
      clientId: "c",
      accessTokenRef: {
        storeId: "t",
        path: `secret-${id}`,
        field: "access_token",
      },
      scopes: [],
      tokenUrl: "https://github.com/login/oauth/access_token",
      authorizationUrl: "https://github.com/login/oauth/authorize",
      ...(reach === "full" ? { fullAccess: true as const } : {}),
      ...(typeof reach === "object"
        ? { githubUserTokenScope: { targetId: 42, ...reach } }
        : {}),
    },
  }) as unknown as Connection;

const installationChild = (
  id: string,
  scope: { repositories?: string[]; permissions?: Record<string, string> },
): Connection =>
  ({
    id,
    ownerId: "owner",
    templateId: "github-app",
    name: id,
    inputs: {},
    parentId: "conn-install",
    contributions: [],
    auth: {
      kind: "github-app",
      appId: "1",
      installationId: "2",
      privateKeyRef: { storeId: "t", path: "key", field: "private_key" },
      accessTokenRef: {
        storeId: "t",
        path: `secret-${id}`,
        field: "access_token",
      },
      apiBaseUrl: "https://api.github.com",
      ...scope,
    },
  }) as unknown as Connection;

const grant = (
  agentId: string,
  connectionId: string,
  at: number,
  preferred = false,
): ChildGrant => ({
  agentId,
  connectionId,
  grantedAt: new Date(at),
  preferred,
});

const DOCS_READ = signInChild("docs-read", {
  repositoryIds: [7],
  permissions: { contents: "read" },
});
const WEB_WRITE = signInChild("web-write", {
  repositoryIds: [8],
  permissions: { contents: "write" },
});
const EVERYTHING = signInChild("everything", "full");
const UNKNOWN = signInChild("unknown", "none");

const scopeOf = (child: Connection): GrantScope | null =>
  childGrantScope(child) ?? null;

describe("converting the connections made from a GitHub account", () => {
  // TEST_SCENARIO: the normal case. An Agent holds one connection of the account; its grant of the account gets that connection's exact scope.
  it("gives an agent the exact scope of the one connection it held", () => {
    const plan = planChildConversion(
      [DOCS_READ],
      [grant("coder", "docs-read", 1)],
      new Set(),
    );
    expect(plan.grants).toEqual([
      {
        agentId: "coder",
        scope: scopeOf(DOCS_READ),
        preferred: false,
        keptChildId: "docs-read",
        droppedChildIds: [],
      },
    ]);
    expect(plan.removedChildIds).toEqual(["docs-read"]);
  });

  // TEST_SCENARIO: a connection with full access becomes a grant with no scope, which reaches the same; full access is never given to an Agent whose connection was narrowed.
  it("keeps full access only for an agent that had it", () => {
    const plan = planChildConversion(
      [EVERYTHING, DOCS_READ],
      [grant("admin", "everything", 1), grant("coder", "docs-read", 1)],
      new Set(),
    );
    const scopes = Object.fromEntries(
      plan.grants.map((g) => [g.agentId, g.scope]),
    );
    expect(scopes.admin).toBeNull();
    expect(scopes.coder).toEqual(scopeOf(DOCS_READ));
  });

  // TEST_SCENARIO: two Agents share one connection; each gets its own grant with that same scope.
  it("gives every agent that shared a connection the same scope", () => {
    const plan = planChildConversion(
      [DOCS_READ],
      [grant("a", "docs-read", 1), grant("b", "docs-read", 2)],
      new Set(),
    );
    expect(plan.grants.map((g) => [g.agentId, g.scope])).toEqual([
      ["a", scopeOf(DOCS_READ)],
      ["b", scopeOf(DOCS_READ)],
    ]);
  });

  // TEST_SCENARIO: an Agent holds two connections of one account, read on one repository and write on another. Merged, they would let it write the first. It keeps one, the default one, and the other is named as dropped; with no default it keeps the one it was given first.
  it("never merges two connections of one agent: it keeps one and names the other", () => {
    const withDefault = planChildConversion(
      [DOCS_READ, WEB_WRITE],
      [grant("coder", "docs-read", 1), grant("coder", "web-write", 2, true)],
      new Set(),
    );
    expect(withDefault.grants).toEqual([
      {
        agentId: "coder",
        scope: scopeOf(WEB_WRITE),
        preferred: true,
        keptChildId: "web-write",
        droppedChildIds: ["docs-read"],
      },
    ]);

    const firstGiven = planChildConversion(
      [DOCS_READ, WEB_WRITE],
      [grant("coder", "web-write", 5), grant("coder", "docs-read", 3)],
      new Set(),
    );
    expect(firstGiven.grants[0]).toMatchObject({
      keptChildId: "docs-read",
      scope: scopeOf(DOCS_READ),
      droppedChildIds: ["web-write"],
    });
  });

  // TEST_SCENARIO: an Agent that held no connection of the account gets no grant, and a connection no Agent holds is removed without leaving a grant behind.
  it("gives nothing to an agent that held nothing", () => {
    const plan = planChildConversion([DOCS_READ, WEB_WRITE], [], new Set());
    expect(plan.grants).toEqual([]);
    expect(plan.removedChildIds).toEqual(["docs-read", "web-write"]);
  });

  // TEST_SCENARIO: an Agent already holds the account itself, with whatever scope the owner chose. The conversion does not touch that grant, even though the Agent also holds a wider connection of the account.
  it("leaves alone an agent that already holds the account", () => {
    const plan = planChildConversion(
      [EVERYTHING],
      [grant("coder", "everything", 1)],
      new Set(["coder"]),
    );
    expect(plan.grants).toEqual([]);
    expect(plan.removedChildIds).toEqual(["everything"]);
  });

  // TEST_SCENARIO: a connection that names neither a scope nor full access cannot be read, so it is not converted and not removed, and its Agent gets no grant from it; it is never taken for full access.
  it("never takes a connection with no stated reach for full access", () => {
    const plan = planChildConversion(
      [UNKNOWN, DOCS_READ],
      [grant("coder", "unknown", 1, true), grant("coder", "docs-read", 2)],
      new Set(),
    );
    expect(plan.unconvertibleChildIds).toEqual(["unknown"]);
    expect(plan.removedChildIds).toEqual(["docs-read"]);
    expect(plan.grants[0]).toMatchObject({
      keptChildId: "docs-read",
      scope: scopeOf(DOCS_READ),
    });
  });

  // TEST_SCENARIO: a connection made from an App installation carries its repositories and permissions onto the grant; one with full access becomes a grant with no scope.
  it("carries an installation connection's repositories and permissions", () => {
    const api = installationChild("api", {
      repositories: ["api"],
      permissions: { issues: "write" },
    });
    const plan = planChildConversion(
      [api],
      [grant("bot", "api", 1)],
      new Set(),
    );
    expect(plan.grants[0]!.scope).toEqual({
      kind: "github-installation",
      scope: { repositories: ["api"], permissions: { issues: "write" } },
    });
  });

  // TEST_SCENARIO: the property itself, over every mix of the cases above: each Agent's new scope is exactly the scope of one connection that Agent held before. Nothing is combined and nothing is invented.
  it("gives no agent a scope it did not already hold, in any mix of cases", () => {
    const children = [DOCS_READ, WEB_WRITE, EVERYTHING, UNKNOWN];
    const agents = ["a", "b", "c"];
    const ids = children.map((c) => c.id);
    for (let mask = 0; mask < 1 << (agents.length * ids.length); mask += 7) {
      const grants: ChildGrant[] = [];
      agents.forEach((agentId, a) =>
        ids.forEach((connectionId, c) => {
          const bit = a * ids.length + c;
          if (mask & (1 << bit))
            grants.push(
              grant(agentId, connectionId, (mask >> c) % 5, bit % 3 === 0),
            );
        }),
      );
      const plan = planChildConversion(children, grants, new Set());
      for (const converted of plan.grants) {
        const held = grants
          .filter((g) => g.agentId === converted.agentId)
          .map((g) => children.find((c) => c.id === g.connectionId)!)
          .filter((c) => childGrantScope(c) !== undefined)
          .map(scopeOf);
        expect(held).toContainEqual(converted.scope);
      }
      for (const agentId of agents)
        if (!grants.some((g) => g.agentId === agentId))
          expect(plan.grants.some((g) => g.agentId === agentId)).toBe(false);
    }
  });
});
