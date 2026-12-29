import { TRPCError } from "@trpc/server";
import type {
  Connection,
  ConnectionCreateInput,
  ConnectionView,
  CredentialCheck,
} from "api-server-api";
import { describe, expect, it, vi } from "vitest";

import { configureLogger } from "../../core/logger.js";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { CredentialCheckNotPassed } from "../../modules/connections/domain/credential-check.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import type {
  PendingSecretRequest,
  SecretRequestOutcome,
} from "../../modules/connections/domain/secret-request.js";
import {
  createSecretRequestsService,
  SECRET_REQUEST_TTL_MS,
} from "../../modules/connections/services/secret-requests.js";
import { createAgentSecretRequests } from "../../modules/connections/services/agent-secret-requests.js";

/**
 * TEST_OVERVIEW: a Secret Request lets the user's agent run `dam connection
 * connect` or `update` itself while the user types the secret on a page of
 * the web app. The request holds every non-secret input, the page shows where
 * the secret will go, only the user who made the request can see it or
 * submit it, a request is used once, and the status the CLI polls never
 * carries the secret. A credential whose check does not pass is held: the
 * request stays usable and the page gets the check, until the user fixes the
 * secret or saves it anyway; the saved status carries the check's result.
 */

configureLogger({ level: "error", write: () => {} });

const templates = createConnectionTemplateRegistry(
  buildCatalog({}, { githubPersonalAccessTokens: true }),
);

function world(
  opts: {
    clock?: { now: number };
    connections?: Connection[];
    grants?: Record<string, string[]>;
    createFromTemplate?: (input: ConnectionCreateInput) => Promise<string>;
    check?: CredentialCheck;
    saved?: Partial<ConnectionView>;
  } = {},
) {
  const clock = opts.clock ?? { now: 1_000_000 };
  const pending = createMemoryTtlStore<PendingSecretRequest>(
    SECRET_REQUEST_TTL_MS,
    () => clock.now,
  );
  const outcomes = createMemoryTtlStore<SecretRequestOutcome>(
    SECRET_REQUEST_TTL_MS,
    () => clock.now,
  );
  const createFromTemplate = vi.fn(
    opts.createFromTemplate ?? (async () => "conn-000000000001"),
  );
  const update = vi.fn(async () => {});
  const updateAgentConnections = vi.fn(async () => {});
  const setGrantScope = vi.fn(async (_input: object) => {});
  const repo = {
    get: async (id: string, owner: string) =>
      opts.connections?.find((c) => c.id === id && c.ownerId === owner) ?? null,
    listAgentsForConnection: async (id: string) => opts.grants?.[id] ?? [],
    listChildren: async (parentId: string) =>
      opts.connections?.filter((c) => c.parentId === parentId) ?? [],
    listConnectionsForAgent: async () => [],
  };
  const getConnection = vi.fn(async (id: string) =>
    opts.check || opts.saved
      ? ({
          id,
          ...(opts.check ? { check: opts.check } : {}),
          ...opts.saved,
        } as ConnectionView)
      : null,
  );
  const forOwner = (ownerId: string) =>
    createSecretRequestsService({
      ownerId,
      uiBaseUrl: "https://dam.example.com",
      pending,
      outcomes,
      templates,
      repo,
      connections: {
        createFromTemplate,
        update,
        getConnection,
        updateAgentConnections,
        setGrantScope,
      },
      agentName: async (id) => (id === "agent-1" ? "reviewer" : null),
      now: () => clock.now,
    });
  const forAgent = (ownerId: string, agentId: string) =>
    createAgentSecretRequests({
      ownerId,
      agentId,
      uiBaseUrl: "https://dam.example.com",
      pending,
      outcomes,
      templates,
      repo,
      now: () => clock.now,
    });
  return {
    forOwner,
    forAgent,
    createFromTemplate,
    update,
    updateAgentConnections,
    setGrantScope,
    clock,
  };
}

const githubPat = {
  action: "create",
  connection: {
    templateId: "github-pat",
    name: "my-github",
    authKind: "header",
  },
} as const;

describe("secret requests", () => {
  // TEST_SCENARIO: the CLI gets a link to the web app that carries only a random id, and the page shows the template, the name and every host the token will be sent to with its header, before the user types anything.
  it("returns a link and shows where the secret will go", async () => {
    const w = world();
    const alice = w.forOwner("alice");
    const ticket = await alice.request(githubPat);
    expect(ticket.url).toBe(
      `https://dam.example.com/connections/secret?request=${ticket.requestId}`,
    );
    expect(ticket.requestId).toMatch(/^[A-Za-z0-9_-]{32}$/);

    const view = await alice.get(ticket.requestId);
    expect(view).toMatchObject({
      action: "create",
      connectionName: "my-github",
      templateName: "GitHub (Personal Access Token)",
      authKind: "header",
      unexpectedHosts: [],
      customDestination: false,
      envNames: ["GH_TOKEN"],
      fields: [{ name: "value", label: "Secret value" }],
    });
    expect(view!.destinations).toEqual([
      {
        host: "api.github.com",
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
      {
        host: "github.com",
        headerName: "Authorization",
        valueFormat: "Basic {value}",
      },
      {
        host: "raw.githubusercontent.com",
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
      {
        host: "uploads.github.com",
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
    ]);
    expect(await alice.status(ticket.requestId)).toEqual({
      status: "pending",
    });
  });

  // TEST_SCENARIO: an agent or a prompt injection may point a GitHub token at another host; the page names that host so the user can see the token would leave GitHub.
  it("names a destination the template does not preset", async () => {
    const w = world();
    const alice = w.forOwner("alice");
    const ticket = await alice.request({
      action: "create",
      connection: { ...githubPat.connection, host: "evil.example" },
    });
    const view = await alice.get(ticket.requestId);
    expect(view!.unexpectedHosts).toEqual(["evil.example"]);
  });

  // TEST_SCENARIO: an attacker who makes a request on their own account and sends the link must not collect the victim's token, so another signed-in user can neither see nor submit it, and the attacker's request stays pending.
  it("refuses another user's request", async () => {
    const w = world();
    const ticket = await w.forOwner("attacker").request(githubPat);
    const victim = w.forOwner("victim");

    await expect(victim.get(ticket.requestId)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      victim.submit({
        requestId: ticket.requestId,
        fields: { value: "ghp_victim" },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(victim.cancel(ticket.requestId)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(w.createFromTemplate).not.toHaveBeenCalled();
    expect(await victim.status(ticket.requestId)).toEqual({
      status: "expired",
    });
    expect(await w.forOwner("attacker").status(ticket.requestId)).toEqual({
      status: "pending",
    });
  });

  // TEST_SCENARIO: the submit creates the connection with the stored inputs and the typed secret, the status then says saved with the id and nothing else, and the link cannot be used again.
  it("creates the connection once and reports saved", async () => {
    const w = world();
    const alice = w.forOwner("alice");
    const ticket = await alice.request(githubPat);

    await expect(
      alice.submit({
        requestId: ticket.requestId,
        fields: { value: " ghp_x " },
      }),
    ).resolves.toEqual({
      status: "saved",
      connectionId: "conn-000000000001",
    });
    expect(w.createFromTemplate).toHaveBeenCalledWith(
      { ...githubPat.connection, value: "ghp_x" },
      { holdUnlessPassed: true },
    );
    expect(await alice.status(ticket.requestId)).toEqual({
      status: "saved",
      connectionId: "conn-000000000001",
    });
    await expect(
      alice.submit({ requestId: ticket.requestId, fields: { value: "again" } }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(w.createFromTemplate).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: the create probes the provider and can take seconds; the CLI polls meanwhile and must read pending, not expired, or it reports a failure for a secret that is then saved.
  it("reads pending while the submit is saving", async () => {
    let finish!: (id: string) => void;
    const w = world({
      createFromTemplate: () => new Promise((resolve) => (finish = resolve)),
    });
    const alice = w.forOwner("alice");
    const ticket = await alice.request(githubPat);
    const submitted = alice.submit({
      requestId: ticket.requestId,
      fields: { value: "ghp_x" },
    });
    await vi.waitFor(() => expect(w.createFromTemplate).toHaveBeenCalled());
    expect(await alice.status(ticket.requestId)).toEqual({
      status: "pending",
    });
    finish("conn-000000000002");
    await submitted;
    expect(await alice.status(ticket.requestId)).toEqual({
      status: "saved",
      connectionId: "conn-000000000002",
    });
  });

  // TEST_SCENARIO: a secret the provider refuses must not burn the link, so the user can correct it on the same page while the request is still live.
  it("keeps the request when the create fails", async () => {
    const w = world({
      createFromTemplate: async () => {
        throw new TRPCError({ code: "BAD_REQUEST", message: "bad token" });
      },
    });
    const alice = w.forOwner("alice");
    const ticket = await alice.request(githubPat);
    await expect(
      alice.submit({ requestId: ticket.requestId, fields: { value: "bad" } }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: "bad token" });
    expect(await alice.status(ticket.requestId)).toEqual({
      status: "pending",
    });
  });

  // TEST_SCENARIO: a token whose check fails is held: the page gets the check to show the reason, nothing is saved, the link still works and the CLI keeps waiting, so the user can fix the token on the same page.
  it("holds a credential whose check does not pass", async () => {
    const check: CredentialCheck = {
      status: "failed",
      reason: "GitHub refused the token (Bad credentials)",
      at: "2026-10-22T08:00:00.000Z",
    };
    const w = world({
      createFromTemplate: async () => {
        throw new CredentialCheckNotPassed(check);
      },
    });
    const alice = w.forOwner("alice");
    const ticket = await alice.request(githubPat);
    await expect(
      alice.submit({ requestId: ticket.requestId, fields: { value: "bad" } }),
    ).resolves.toEqual({ status: "check-not-passed", check });
    expect(await alice.status(ticket.requestId)).toEqual({
      status: "pending",
    });
  });

  // TEST_SCENARIO: the user confirms Save anyway; the save no longer holds on the check, and the status the CLI reads carries the failed check so the agent does not call the connection ready.
  it("saves anyway and reports the check to the CLI", async () => {
    const check: CredentialCheck = {
      status: "failed",
      reason: "GitHub refused the token (Bad credentials)",
      at: "2026-10-22T08:00:00.000Z",
    };
    const w = world({ check });
    const alice = w.forOwner("alice");
    const ticket = await alice.request(githubPat);
    await expect(
      alice.submit({
        requestId: ticket.requestId,
        fields: { value: "bad" },
        saveAnyway: true,
      }),
    ).resolves.toEqual({
      status: "saved",
      connectionId: "conn-000000000001",
      check,
    });
    expect(w.createFromTemplate).toHaveBeenCalledWith(
      expect.objectContaining({ value: "bad" }),
      { holdUnlessPassed: false },
    );
    expect(await alice.status(ticket.requestId)).toEqual({
      status: "saved",
      connectionId: "conn-000000000001",
      check,
    });
  });

  // TEST_SCENARIO: the page takes exactly the fields of the auth kind, so a request for a key pair needs both keys and no other field reaches the connection.
  it("takes the fields of the auth kind only", async () => {
    const w = world();
    const alice = w.forOwner("alice");
    const ticket = await alice.request({
      action: "create",
      connection: {
        templateId: "s3-compatible",
        name: "bucket",
        authKind: "sigv4",
        endpoint: "https://s3.example.com",
      },
    });
    expect((await alice.get(ticket.requestId))!.destinations).toEqual([
      { host: "s3.example.com", signed: true },
    ]);
    await expect(
      alice.submit({
        requestId: ticket.requestId,
        fields: { accessKeyId: "AKIA" },
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      alice.submit({
        requestId: ticket.requestId,
        fields: { accessKeyId: "AKIA", secretAccessKey: "s", host: "x" },
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await alice.submit({
      requestId: ticket.requestId,
      fields: { accessKeyId: "AKIA", secretAccessKey: "s" },
    });
    expect(w.createFromTemplate).toHaveBeenCalledWith(
      expect.objectContaining({ accessKeyId: "AKIA", secretAccessKey: "s" }),
      { holdUnlessPassed: true },
    );
  });

  // TEST_SCENARIO: a rotation shows the stored connection, the agents it is granted to, and rotates its credential through the same update path as the CLI.
  it("rotates an existing connection's credential", async () => {
    const conn: Connection = {
      id: "conn-abc",
      ownerId: "alice",
      templateId: "github-app",
      name: "bot",
      inputs: {},
      auth: {
        kind: "github-app",
        appId: "1",
        installationId: "2",
        privateKeyRef: { path: "p", field: "private_key" },
        accessTokenRef: { path: "p", field: "access_token" },
        apiBaseUrl: "https://api.github.com",
      },
      contributions: [
        {
          kind: "egress-inject",
          host: "api.github.com",
          headerName: "Authorization",
          valueFormat: "Bearer {value}",
        },
      ],
    };
    const w = world({
      connections: [conn],
      grants: { "conn-abc": ["agent-1"] },
    });
    const alice = w.forOwner("alice");
    const ticket = await alice.request({
      action: "update",
      connectionId: "conn-abc",
    });
    expect(await alice.get(ticket.requestId)).toMatchObject({
      action: "update",
      connectionId: "conn-abc",
      grantedAgents: [{ id: "agent-1", name: "reviewer" }],
      fields: [{ name: "privateKey", multiline: true }],
    });
    await alice.submit({
      requestId: ticket.requestId,
      fields: { privateKey: "PEM" },
    });
    expect(w.update).toHaveBeenCalledWith(
      "conn-abc",
      { value: "PEM" },
      { holdUnlessPassed: true },
    );
    await expect(
      w.forOwner("bob").request({ action: "update", connectionId: "conn-abc" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  // TEST_SCENARIO: an OAuth connection signs in through the browser and takes no secret here, so a request for one is refused rather than sending the user to a page with nothing to type.
  it("refuses a connection that takes no secret on the page", async () => {
    const w = world({
      connections: [
        {
          id: "conn-mcp",
          ownerId: "alice",
          templateId: "custom-mcp-none",
          name: "mcp",
          inputs: {},
          auth: { kind: "none" },
          contributions: [],
        },
      ],
    });
    await expect(
      w
        .forOwner("alice")
        .request({ action: "update", connectionId: "conn-mcp" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  // TEST_SCENARIO: a link stops working after ten minutes, and the CLI reads that as expired rather than waiting forever.
  it("expires after the time limit", async () => {
    const clock = { now: 0 };
    const w = world({ clock });
    const alice = w.forOwner("alice");
    const ticket = await alice.request(githubPat);
    clock.now = SECRET_REQUEST_TTL_MS + 1;
    expect(await alice.status(ticket.requestId)).toEqual({
      status: "expired",
    });
    await expect(alice.get(ticket.requestId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  // TEST_SCENARIO: the user can turn the request down on the page, and the CLI then stops waiting with a cancelled status.
  it("reports a cancelled request", async () => {
    const w = world();
    const alice = w.forOwner("alice");
    const ticket = await alice.request(githubPat);
    await alice.cancel(ticket.requestId);
    expect(await alice.status(ticket.requestId)).toEqual({
      status: "cancelled",
    });
    await expect(alice.get(ticket.requestId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  // TEST_SCENARIO: inputs the builder would refuse fail when the CLI makes the request, not after the user typed the secret.
  it("refuses an input the connection builder refuses", async () => {
    const w = world();
    await expect(
      w.forOwner("alice").request({
        action: "create",
        connection: {
          templateId: "s3-compatible",
          name: "bucket",
          authKind: "sigv4",
          endpoint: "http://s3.example.com",
        },
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("secret requests an agent makes", () => {
  // TEST_SCENARIO: an agent asks its owner for a token; the page names the agent, and the connection the owner saves is granted to that agent, which reads back only that it was saved and granted.
  it("grants the saved connection to the agent that asked", async () => {
    const w = world();
    const agent = w.forAgent("alice", "agent-1");
    const ticket = await agent.request(githubPat);
    const alice = w.forOwner("alice");
    expect(await alice.get(ticket.requestId)).toMatchObject({
      requestedBy: { id: "agent-1", name: "reviewer" },
      unexpectedHosts: [],
    });
    expect(
      await alice.submit({
        requestId: ticket.requestId,
        fields: { value: "t" },
      }),
    ).toMatchObject({ status: "saved", granted: true });
    expect(w.updateAgentConnections).toHaveBeenCalledWith("agent-1", {
      grant: ["conn-000000000001"],
      revoke: [],
    });
    expect(await agent.status(ticket.requestId)).toEqual({
      status: "saved",
      connectionId: "conn-000000000001",
      granted: true,
    });
    expect(
      await w.forAgent("alice", "agent-2").status(ticket.requestId),
    ).toEqual({ status: "expired" });
  });

  // TEST_SCENARIO: a grant the platform refuses still saves the secret, and both the owner's page and the agent learn that the agent did not get the connection.
  it("tells the owner and the agent when the grant fails", async () => {
    const w = world();
    w.updateAgentConnections.mockRejectedValueOnce(new Error("conflict"));
    const agent = w.forAgent("alice", "agent-1");
    const ticket = await agent.request(githubPat);
    expect(
      await w
        .forOwner("alice")
        .submit({ requestId: ticket.requestId, fields: { value: "t" } }),
    ).toMatchObject({ status: "saved", granted: false });
    expect(await agent.status(ticket.requestId)).toMatchObject({
      granted: false,
    });
  });

  // TEST_SCENARIO: an agent asks for a GitHub App installation narrowed to repositories and permissions, which the page shows. The owner's save keeps the installation alone, with no connection made from it, and gives the agent the installation with that scope on its grant in one step. Asked for nothing, the agent gets no grant and is told so.
  it("gives the agent that asked the installation with the scope it asked for", async () => {
    const w = world({ saved: { isParent: true } });
    const agent = w.forAgent("alice", "agent-1");
    const alice = w.forOwner("alice");

    const narrowed = await agent.requestNew({
      templateId: "github-app",
      name: "my-app",
      inputs: {
        appId: "1",
        installationId: "2",
        repositories: "docs",
        permissions: "contents:read",
      },
    });
    expect((await alice.get(narrowed.requestId))?.githubAppAccess).toEqual({
      repositories: ["docs"],
      permissions: { contents: "read" },
    });
    expect(
      await alice.submit({
        requestId: narrowed.requestId,
        fields: { privateKey: "pem" },
      }),
    ).toMatchObject({ status: "saved", granted: true });
    const created = w.createFromTemplate.mock.calls[0]![0];
    expect(created).not.toHaveProperty("repositories");
    expect(created).not.toHaveProperty("permissions");
    expect(w.setGrantScope).toHaveBeenCalledWith({
      agentId: "agent-1",
      connectionId: "conn-000000000001",
      scope: {
        kind: "github-installation",
        scope: { repositories: ["docs"], permissions: { contents: "read" } },
      },
    });

    const bare = await agent.requestNew({
      templateId: "github-app",
      name: "my-app",
      inputs: { appId: "1", installationId: "2" },
    });
    expect((await alice.get(bare.requestId))?.githubAppAccess).toEqual({});
    expect(
      await alice.submit({
        requestId: bare.requestId,
        fields: { privateKey: "pem" },
      }),
    ).toMatchObject({ status: "saved", granted: false });
    expect(w.setGrantScope).toHaveBeenCalledTimes(1);
    expect(w.updateAgentConnections).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: full access to a GitHub App installation is the owner's choice, so an agent asking for it is refused.
  it("refuses an agent's request for full access", async () => {
    const agent = world().forAgent("alice", "agent-1");
    await expect(
      agent.request({
        action: "create",
        connection: {
          templateId: "github-app",
          name: "my-app",
          authKind: "github-app",
          appId: "1",
          installationId: "2",
          fullAccess: true,
        },
      }),
    ).rejects.toThrow(/only your owner/);
  });

  // TEST_SCENARIO: the owner asks for a GitHub App installation and names repositories, with no agent behind the request. An installation is connected whole, and there is no agent to give those repositories to, so the request is refused instead of the scope being dropped without a word.
  it("refuses a scope on a request no agent asked", async () => {
    const alice = world().forOwner("alice");
    const installation = {
      templateId: "github-app",
      name: "my-app",
      authKind: "github-app" as const,
      appId: "1",
      installationId: "2",
    };
    for (const reach of [
      { repositories: "docs" },
      { permissions: "contents:read" },
      { fullAccess: true },
    ]) {
      await expect(
        alice.request({
          action: "create",
          connection: { ...installation, ...reach },
        }),
      ).rejects.toThrow(/connected whole/);
    }
    await expect(
      alice.request({ action: "create", connection: installation }),
    ).resolves.toMatchObject({ requestId: expect.any(String) });
  });

  // TEST_SCENARIO: a connection made from a GitHub App installation mints with the installation's key, so a new key is asked for on the installation, not on the connection.
  it("refuses a new key for a connection made from an installation", async () => {
    const child = {
      id: "conn-child",
      ownerId: "alice",
      templateId: "github-app",
      name: "my-app",
      parentId: "conn-parent",
      auth: { kind: "github-app" },
    } as Connection;
    const w = world({ connections: [child] });
    await expect(
      w.forOwner("alice").request({ action: "update", connectionId: child.id }),
    ).rejects.toThrow(/replace the key on the installation/);
  });

  // TEST_SCENARIO: a new key for a GitHub App installation re-mints the token of every connection made from it, so the page names the agents that hold those connections, not the installation's own grants, which it never has.
  it("names the agents of the connections made from an installation", async () => {
    const installation = {
      id: "conn-parent",
      ownerId: "alice",
      templateId: "github-app",
      name: "my-app",
      isParent: true,
      contributions: [],
      auth: { kind: "github-app" },
    } as unknown as Connection;
    const child = {
      ...installation,
      id: "conn-child",
      isParent: undefined,
      parentId: "conn-parent",
    } as unknown as Connection;
    const w = world({
      connections: [installation, child],
      grants: { "conn-child": ["agent-1"] },
    });
    const alice = w.forOwner("alice");
    const ticket = await alice.request({
      action: "update",
      connectionId: "conn-parent",
    });
    expect(await alice.get(ticket.requestId)).toMatchObject({
      isParent: true,
      grantedAgents: [{ id: "agent-1", name: "reviewer" }],
    });
  });

  // TEST_SCENARIO: the agent's tool takes loose inputs; the server fills in the template's auth kind and refuses inputs the template does not take, naming the field.
  it("builds a request from a template id, a name and loose inputs", async () => {
    const agent = world().forAgent("alice", "agent-1");
    await expect(
      agent.requestNew({ templateId: "github-pat", name: "my-github" }),
    ).resolves.toMatchObject({ requestId: expect.any(String) });
    await expect(
      agent.requestNew({ templateId: "github-pat", name: "Bad Name!" }),
    ).rejects.toThrow(/name/);
  });

  // TEST_SCENARIO: an agent cannot steer a secret to a host it chose, nor ask for a new secret of a connection it does not hold, because the owner trusts the page to send the secret where the service lives.
  it("refuses a host the template does not preset and a connection not granted", async () => {
    const held = {
      id: "conn-abc",
      ownerId: "alice",
      templateId: "github-pat",
      name: "gh",
      auth: { kind: "header" },
    } as Connection;
    const w = world({
      connections: [held],
      grants: { "conn-abc": ["agent-2"] },
    });
    const agent = w.forAgent("alice", "agent-1");
    await expect(
      agent.request({
        action: "create",
        connection: { ...githubPat.connection, host: "evil.example" },
      }),
    ).rejects.toThrow(/presets/);
    await expect(
      agent.request({ action: "update", connectionId: "conn-abc" }),
    ).rejects.toBeInstanceOf(TRPCError);
    await expect(
      w
        .forAgent("alice", "agent-2")
        .request({ action: "update", connectionId: "conn-abc" }),
    ).resolves.toMatchObject({ requestId: expect.any(String) });
  });
});
