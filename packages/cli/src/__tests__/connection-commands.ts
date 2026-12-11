import type {
  ClusterCaProbe,
  ConnectionCreateInput,
  ConnectionCredentialUpdate,
  ConnectionRequestSecretInput,
  ConnectionTemplateView,
  ConnectionToolAccess,
  ConnectionView,
  CredentialCheck,
  GitHubAppInstallationProbe,
  GitHubUserTokenProbe,
  GrantScope,
  GrantToolAccess,
  SecretRequestState,
  SecretRequestTicket,
  ToolMode,
} from "api-server-api";
import { TRPCClientError } from "@trpc/client";
import type { Result } from "../result.js";
import type { AgentService } from "../modules/agent/index.js";
import type { AgentGrant } from "../modules/connection/domain/default-account.js";
import type {
  AuthRequiredError,
  TransportError,
} from "../modules/shared/errors.js";
import {
  AuthRequiredAtTransportError,
  type TrpcClient,
} from "../modules/shared/trpc/trpc-client.js";
import { NO_GRANTS, type SharingService } from "../modules/sharing/index.js";
import {
  captureCommandOutput,
  commandOutput,
  ok,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

type StubResult<T> = Promise<Result<T, TransportError | AuthRequiredError>>;

export interface ConnectionStubs {
  list?: () => StubResult<readonly ConnectionView[]>;
  listTemplates?: () => StubResult<readonly ConnectionTemplateView[]>;
  createConnection?: (
    input: ConnectionCreateInput,
  ) => StubResult<{ id: string }>;
  update?: (
    id: string,
    credential: ConnectionCredentialUpdate,
  ) => StubResult<void>;
  startOAuth?: (connectionId: string) => StubResult<{ authUrl: string }>;
  requestSecret?: (
    input: ConnectionRequestSecretInput,
  ) => StubResult<SecretRequestTicket>;
  secretRequestStatus?: (requestId: string) => StubResult<SecretRequestState>;
  discoverMcp?: (url: string) => StubResult<{ auth: "oauth" | "none" }>;
  probeClusterCa?: (host: string) => StubResult<ClusterCaProbe>;
  getConnection?: (id: string) => StubResult<ConnectionView | null>;
  checkCredential?: (id: string) => StubResult<CredentialCheck | null>;
  agentGrants?: (agentId: string) => StubResult<readonly AgentGrant[]>;
  setDefault?: (agentId: string, connectionId: string) => StubResult<void>;
  updateAgentConnections?: (input: {
    agentId: string;
    grant: string[];
    revoke: string[];
  }) => StubResult<void>;
  disconnect?: (id: string) => StubResult<void>;
  probeGitHubUserToken?: (id: string) => StubResult<GitHubUserTokenProbe>;
  probeGitHubApp?: (id: string) => StubResult<GitHubAppInstallationProbe>;
  setToolMode?: (input: { id: string; mode: ToolMode }) => StubResult<void>;
  setGrantToolAccess?: (input: {
    agentId: string;
    connectionId: string;
    access: GrantToolAccess;
  }) => StubResult<void>;
  setGrantScope?: (input: {
    agentId: string;
    connectionId: string;
    scope: GrantScope | null;
  }) => StubResult<void>;
  refreshTools?: (id: string) => StubResult<ConnectionToolAccess>;
}

function unwrap<T>(res: Result<T, TransportError | AuthRequiredError>): T {
  if (res.ok) return res.value;
  if (res.error.kind === "auth-required") {
    throw new AuthRequiredAtTransportError(res.error.reason);
  }
  if (res.error.serverCode !== undefined)
    throw TRPCClientError.from({
      error: {
        code: -32000,
        message: res.error.reason,
        data: { code: res.error.serverCode },
      },
    } as never);
  throw new Error(res.error.reason);
}

function fakeConnectionsTrpc(stubs: ConnectionStubs): TrpcClient {
  return {
    connections: {
      list: { query: async () => unwrap(await stubs.list!()) },
      listTemplates: {
        query: async () => unwrap(await stubs.listTemplates!()),
      },
      create: {
        mutate: async (input: ConnectionCreateInput) =>
          unwrap(await stubs.createConnection!(input)),
      },
      update: {
        mutate: async ({
          id,
          ...credential
        }: { id: string } & ConnectionCredentialUpdate) =>
          unwrap(await stubs.update!(id, credential)),
      },
      startOAuth: {
        mutate: async ({ connectionId }: { connectionId: string }) =>
          unwrap(await stubs.startOAuth!(connectionId)),
      },
      requestSecret: {
        mutate: async (input: ConnectionRequestSecretInput) =>
          unwrap(await stubs.requestSecret!(input)),
      },
      secretRequestStatus: {
        query: async ({ requestId }: { requestId: string }) =>
          unwrap(await stubs.secretRequestStatus!(requestId)),
      },
      discoverMcp: {
        mutate: async ({ url }: { url: string }) =>
          unwrap(await stubs.discoverMcp!(url)),
      },
      probeClusterCa: {
        mutate: async ({ host }: { host: string }) =>
          unwrap(await stubs.probeClusterCa!(host)),
      },
      get: {
        query: async ({ id }: { id: string }) =>
          unwrap(await stubs.getConnection!(id)),
      },
      checkCredential: {
        mutate: async ({ id }: { id: string }) =>
          unwrap(await stubs.checkCredential!(id)),
      },
      getAgentConnections: {
        query: async ({ agentId }: { agentId: string }) => ({
          connections: stubs.agentGrants
            ? unwrap(await stubs.agentGrants(agentId))
            : [],
        }),
      },
      setPreferredConnection: {
        mutate: async ({
          agentId,
          connectionId,
        }: {
          agentId: string;
          connectionId: string;
        }) => unwrap(await stubs.setDefault!(agentId, connectionId)),
      },
      updateAgentConnections: {
        mutate: async (input: {
          agentId: string;
          grant: string[];
          revoke: string[];
        }) =>
          stubs.updateAgentConnections
            ? unwrap(await stubs.updateAgentConnections(input))
            : undefined,
      },
      delete: {
        mutate: async ({ id }: { id: string }) =>
          unwrap(await stubs.disconnect!(id)),
      },
      probeGitHubUserTokenForConnection: {
        mutate: async ({ connectionId }: { connectionId: string }) =>
          unwrap(await stubs.probeGitHubUserToken!(connectionId)),
      },
      probeGitHubAppInstallationForConnection: {
        mutate: async ({ connectionId }: { connectionId: string }) =>
          unwrap(await stubs.probeGitHubApp!(connectionId)),
      },
      setToolMode: {
        mutate: async (input: { id: string; mode: ToolMode }) =>
          unwrap(await stubs.setToolMode!(input)),
      },
      setGrantToolAccess: {
        mutate: async (input: {
          agentId: string;
          connectionId: string;
          access: GrantToolAccess;
        }) => unwrap(await stubs.setGrantToolAccess!(input)),
      },
      setGrantScope: {
        mutate: async (input: {
          agentId: string;
          connectionId: string;
          scope: GrantScope | null;
        }) => unwrap(await stubs.setGrantScope!(input)),
      },
      refreshTools: {
        mutate: async ({ id }: { id: string }) =>
          unwrap(await stubs.refreshTools!(id)),
      },
    },
  } as unknown as TrpcClient;
}

export const view = (over: Partial<ConnectionView>): ConnectionView => ({
  id: "conn-x",
  ownerId: "user-1",
  templateId: "github",
  category: "app",
  name: "x",
  status: "active",
  authKind: "oauth",
  contributions: [],
  hosts: [],
  ...over,
});

export const signIn = view({
  id: "conn-signin",
  name: "github",
  hosts: ["github.com"],
  isParent: true,
  githubUserToken: {},
});
export const fullChild = view({
  id: "conn-gh",
  name: "github",
  hosts: ["github.com"],
  parentId: "conn-signin",
  fullAccess: true,
  githubUserToken: {},
});
export const narrowedChild = view({
  id: "conn-gh",
  name: "github",
  hosts: ["github.com"],
  parentId: "conn-signin",
  githubUserToken: {
    scope: {
      targetId: 11,
      targetLogin: "acme",
      repositoryIds: [101],
      permissions: { contents: "read" },
    },
  },
});
export const docsChild = view({
  id: "conn-docs",
  name: "github-docs",
  hosts: ["github.com"],
  parentId: "conn-signin",
  githubUserToken: {
    scope: {
      targetId: 11,
      targetLogin: "acme",
      repositoryIds: [102],
      repositoryNames: ["web"],
    },
  },
});
export const installation = view({
  id: "conn-inst",
  name: "my-app",
  templateId: "github-app",
  authKind: "github-app",
  isParent: true,
});
export const app = view({
  id: "conn-app",
  name: "my-app",
  templateId: "github-app",
  authKind: "github-app",
  parentId: "conn-inst",
  githubAppScope: {
    repositories: ["api"],
    permissions: { issues: "write" },
  },
});
export const slack = view({
  id: "conn-slack",
  name: "slack",
  templateId: "slack",
});

export const probe: GitHubUserTokenProbe = {
  installations: [
    {
      installationId: 1,
      targetId: 11,
      accountLogin: "acme",
      permissions: { contents: "write", pull_requests: "write" },
      repositorySelection: "selected",
      repositories: [
        { id: 101, name: "api" },
        { id: 102, name: "web" },
      ],
    },
    {
      installationId: 2,
      targetId: 22,
      accountLogin: "octo",
      permissions: { contents: "read" },
      repositorySelection: "all",
      repositories: [{ id: 201, name: "dotfiles" }],
    },
  ],
};

export const deps = (
  stubs: ConnectionStubs,
  agents?: Partial<AgentService>,
) => ({
  ...okPreflightDeps(),
  buildTrpc: () => fakeConnectionsTrpc(stubs),
  createAgentService: () => {
    if (!agents) throw new Error("no agent lookup expected");
    return agents as AgentService;
  },
  createSharingService: (): SharingService => ({
    telegramChats: async () => ok([]),
    heldGrants: async () => ok(NO_GRANTS),
  }),
  browserOpener: {
    open: async () => ok(undefined),
  },
});

export {
  captureCommandOutput as captureOutput,
  commandOutput as output,
  ok,
  runCommand as run,
};

export const FULL_SIGN_IN =
  "FULL ACCESS — every account, repository and permission the sign-in reaches";
