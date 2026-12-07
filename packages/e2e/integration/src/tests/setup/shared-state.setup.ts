// TEST_OVERVIEW: the shared state the integration suite's specs run on, made by setup and not by a spec, so any spec can be deleted without breaking the ones after it: the stored login of the shared account, its Terms accepted and no assistant, the custom-header connection and the model provider the suite's mock agent holds, and that agent, running.
import { expect, test as setup } from "@playwright/test";

import { baseUrl } from "../../config.js";
import {
  expectAgentEnv,
  leaveNoAssistant,
  waitForAgentRunning,
} from "../../lib/agents.js";
import { createApiClient } from "../../lib/api-client.js";
import { getAccessToken, submitKeycloakLoginForm } from "../../lib/auth.js";
import {
  agentName,
  connectionHost,
  connectionName,
  envName,
  harnessName,
  headerName,
  mockDefaultReply,
  sentinel,
  valueFormat,
} from "../../lib/fixtures.js";

const storageStatePath = "./.auth/user.json";

// TEST_SCENARIO: the shared account signs in through Keycloak and accepts the Terms in the browser, and its session is stored for every spec that drives the web UI as it.
setup("sign the shared account in and store its session", async ({ page }) => {
  await page.goto(baseUrl);
  await page.waitForURL(/\/realms\/platform\/protocol\/openid-connect\/auth/);
  await submitKeycloakLoginForm(page);
  const termsButton = page.getByRole("button", {
    name: /I accept the Terms of Use/,
  });
  const appSidebar = page.getByTestId("app-sidebar");
  await expect(termsButton.or(appSidebar)).toBeVisible();
  if (await termsButton.isVisible()) {
    await termsButton.click();
    await page.waitForURL(`${baseUrl}/`);
  }
  await expect(appSidebar).toBeVisible();
  await page.context().storageState({ path: storageStatePath });
});

// TEST_SCENARIO: the shared account holds no assistant, as the specs that do not test the assistant expect: a create runs behind the request that asked for one, so the wait lets it settle and the Agent it made is then deleted.
setup("take away the shared account's assistant", async () => {
  setup.setTimeout(240_000);
  const api = createApiClient(await getAccessToken());
  const terms = await api.terms.current.query();
  await api.terms.accept.mutate({ version: terms.version });
  await leaveNoAssistant(api);
});

// TEST_SCENARIO: the shared account holds the custom-header connection the injection and egress specs read, a model provider, and the suite's mock agent with that connection, running and reading its default reply.
setup("make the suite's connection, provider and mock agent", async () => {
  setup.setTimeout(300_000);
  const api = createApiClient(await getAccessToken());
  const existingConnection = (await api.connections.list.query()).find(
    (c) => c.name === connectionName,
  );
  const connectionId =
    existingConnection?.id ??
    (
      await api.connections.create.mutate({
        templateId: "custom-header",
        authKind: "header",
        name: connectionName,
        host: connectionHost,
        headerName,
        valueFormat,
        value: sentinel,
        envName,
      })
    ).id;
  if (
    !(await api.connections.list.query()).some((c) => c.templateId === "openai")
  )
    await api.connections.create.mutate({
      templateId: "openai",
      name: "openai",
      authKind: "header",
      value: "sk-e2e-dummy-key",
    });
  if (!(await api.agents.list.query()).some((a) => a.name === agentName))
    await api.agents.create.mutate({
      name: agentName,
      templateId: harnessName,
      connectionIds: [connectionId],
    });
  const agentId = await waitForAgentRunning(api, agentName);
  await expectAgentEnv(
    api,
    agentId,
    "MOCK_DEFAULT_REPLY",
    mockDefaultReply,
    "the mock agent's harness never ran with its env",
  );
});
