import { Command } from "commander";
import type { CompatService, ConfigService } from "../cli/index.js";
import { buildLoginCommand } from "./commands/login.js";
import { buildLogoutCommand } from "./commands/logout.js";
import { buildStatusCommand } from "./commands/status.js";
import { buildSwitchCommand } from "./commands/switch.js";
import { buildTokenCreateCommand } from "./commands/token-create.js";
import { buildTokenListCommand } from "./commands/token-list.js";
import { buildTokenRevokeCommand } from "./commands/token-revoke.js";
import {
  createTrpcClient,
  type TrpcClient,
} from "../shared/trpc/trpc-client.js";
import { createAuthConfigProbe } from "./infrastructure/auth-config-probe.js";
import type { AuthStore } from "./infrastructure/auth-store.js";
import { createProcessAuthEnvReader } from "./infrastructure/auth-env-reader.js";
import { defaultAuthPath } from "./infrastructure/auth-path.js";
import { createTomlAuthStore } from "./infrastructure/auth-store.js";
import { createBrowserOpener } from "./infrastructure/browser-opener.js";
import { createDeviceFlowClient } from "./infrastructure/device-flow-client.js";
import { createOidcDiscovery } from "./infrastructure/oidc-discovery.js";
import { createRevokeClient } from "./infrastructure/revoke-client.js";
import { createTokenEndpointClient } from "./infrastructure/token-endpoint-client.js";
import {
  createAuthService,
  type AuthService,
} from "./services/auth-service.js";
import {
  createTokenProvider,
  type HostMetadataResolver,
  type TokenProvider,
} from "./services/token-provider.js";
import { err, ok } from "../../result.js";

export interface AuthModuleOptions {
  compatService: CompatService;
  configService: ConfigService;
}

export interface AuthModule {
  commands: ReadonlyArray<Command>;
  exports: { tokenProvider: TokenProvider };
}

function createTokenEndpointResolver(
  authStore: AuthStore,
  oidcDiscovery: ReturnType<typeof createOidcDiscovery>,
): HostMetadataResolver {
  const cache = new Map<string, { tokenEndpoint: string }>();
  return {
    async resolve(host) {
      const stored = await authStore.read();
      if (!stored.ok) {
        return err({
          kind: "refresh-failed",
          host,
          reason: stored.error.reason,
        });
      }
      const saved = stored.value.get(host);
      if (saved === undefined) {
        return err({
          kind: "refresh-failed",
          host,
          reason: `no saved sign-in for ${host}`,
        });
      }
      const key = `${host}\n${saved.issuer}`;
      const cached = cache.get(key);
      if (cached) return ok(cached);
      const oidc = await oidcDiscovery.discover(saved.issuer);
      if (!oidc.ok) {
        return err({
          kind: "refresh-failed",
          host,
          reason: oidc.error.message,
        });
      }
      const value = { tokenEndpoint: oidc.value.tokenEndpoint };
      cache.set(key, value);
      return ok(value);
    },
  };
}

export function composeAuthModule(opts: AuthModuleOptions): AuthModule {
  const authStore = createTomlAuthStore(defaultAuthPath());
  const authEnvReader = createProcessAuthEnvReader();
  const authConfigProbe = createAuthConfigProbe();
  const oidcDiscovery = createOidcDiscovery();
  const deviceFlowClient = createDeviceFlowClient();
  const tokenEndpointClient = createTokenEndpointClient();
  const revokeClient = createRevokeClient();
  const browserOpener = createBrowserOpener();

  const hostMetadata = createTokenEndpointResolver(authStore, oidcDiscovery);

  const tokenProvider = createTokenProvider({
    authStore,
    authEnvReader,
    tokenEndpointClient,
    hostMetadata,
  });

  const authService: AuthService = createAuthService({
    compatService: opts.compatService,
    configService: opts.configService,
    authConfigProbe,
    oidcDiscovery,
    deviceFlowClient,
    tokenEndpointClient,
    revokeClient,
    browserOpener,
    authStore,
    authEnvReader,
    savedTokenProvider: tokenProvider,
  });

  const authParent = new Command("auth").description(
    "Authenticate against a Platform deployment (OAuth 2.0 Device Authorization Grant)",
  );
  authParent.addCommand(
    buildLoginCommand({
      authService,
      configService: opts.configService,
      authEnvReader,
    }),
  );
  authParent.addCommand(
    buildLogoutCommand({
      authService,
      configService: opts.configService,
    }),
  );
  authParent.addCommand(buildStatusCommand({ authService }));
  authParent.addCommand(buildSwitchCommand({ authService }));

  const buildTrpc: (host: string) => TrpcClient = (host) =>
    createTrpcClient({ host, tokenProvider });
  const tokenParent = new Command("token").description(
    "Manage API keys for headless / CI use",
  );
  tokenParent.addCommand(
    buildTokenCreateCommand({
      configService: opts.configService,
      buildTrpc,
    }),
  );
  tokenParent.addCommand(
    buildTokenListCommand({
      configService: opts.configService,
      buildTrpc,
    }),
  );
  tokenParent.addCommand(
    buildTokenRevokeCommand({
      configService: opts.configService,
      buildTrpc,
    }),
  );
  authParent.addCommand(tokenParent);

  return {
    commands: [authParent],
    exports: { tokenProvider },
  };
}
