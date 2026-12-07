import { expect, test } from "@playwright/test";
import { connectionEgressPlaceholder } from "api-server-api";

import {
  deleteAgentIfPresent,
  expectAgentEnv,
  waitForAgentIdRunning,
  waitForAgentRunning,
  wakeAgent,
} from "../../lib/agents.js";
import {
  createApiClient,
  createRefreshingApiClient,
} from "../../lib/api-client.js";
import { getAccessToken } from "../../lib/auth.js";
import { refreshingToken } from "../../lib/backend.js";
import { getConnectionId } from "../../lib/connections.js";
import {
  agentName,
  connectionName,
  echoUrl,
  envName,
  harnessName,
  sentinel,
} from "../../lib/fixtures.js";

const UNNAMED_AGENT = "e2e-injection-unnamed";

const unnamedApi = createRefreshingApiClient(refreshingToken());

test.afterAll(async () => {
  await deleteAgentIfPresent(unnamedApi, UNNAMED_AGENT);
});

test("connection injects the credential (env placeholder + egress after Envoy)", async () => {
  test.setTimeout(300_000);

  const token = await getAccessToken();
  const api = createApiClient(token);
  const agentId = await waitForAgentRunning(api, agentName);
  const placeholder = connectionEgressPlaceholder(
    await getConnectionId(api, connectionName),
  );

  await test.step("env rail: agent sees only the placeholder", async () => {
    await expectAgentEnv(
      api,
      agentId,
      envName,
      placeholder,
      `env ${envName} did not converge to the placeholder`,
    );
  });

  await test.step("egress rail: real value injected after Envoy", async () => {
    await expect
      .poll(
        async () => {
          try {
            const { body } = await api.e2e.performFetch.mutate({
              agentId,
              url: echoUrl,
              headers: { "x-api-key": placeholder },
            });
            return body;
          } catch {
            return "";
          }
        },
        {
          timeout: 120_000,
          intervals: [3_000],
          message:
            "echo endpoint did not return the injected credential after Envoy",
        },
      )
      .toContain(sentinel);
  });
});

// TEST_SCENARIO: an agent created with requireConnectionAddress false still gets no credential on a request that names no Connection, since every gateway gates a Connection's credential on its address. The suite's agent requires naming, and the browser specs need it to, so this one gets an agent of its own. The addressed request first proves the gateway injects, so the unaddressed one that follows is judged against a gateway that is up. A second running agent can hibernate the suite's agent on a small node, so the test removes its own agent before it ends and wakes the suite's agent for the specs after it.
test("an agent that does not require naming gets no credential on a request that names no connection", async () => {
  test.setTimeout(900_000);

  const api = unnamedApi;
  await deleteAgentIfPresent(api, UNNAMED_AGENT);
  const connectionId = await getConnectionId(api, connectionName);
  const placeholder = connectionEgressPlaceholder(connectionId);
  let unnamedAgentId = "";

  try {
    await test.step("create an agent that does not require naming", async () => {
      const created = await api.agents.create.mutate({
        name: UNNAMED_AGENT,
        templateId: harnessName,
        connectionIds: [connectionId],
        requireConnectionAddress: false,
      });
      unnamedAgentId = created.id;
      await waitForAgentIdRunning(api, unnamedAgentId);
    });

    await test.step("a request naming the connection gets the credential", async () => {
      await expect
        .poll(
          async () => {
            try {
              const { body } = await api.e2e.performFetch.mutate({
                agentId: unnamedAgentId,
                url: echoUrl,
                headers: { "x-api-key": placeholder },
              });
              return body;
            } catch {
              return "";
            }
          },
          {
            timeout: 120_000,
            intervals: [3_000],
            message:
              "echo endpoint did not return the injected credential after Envoy",
          },
        )
        .toContain(sentinel);
    });

    await test.step("a request naming no connection reaches the host without it", async () => {
      let body = "";
      await expect
        .poll(
          async () => {
            try {
              const result = await api.e2e.performFetch.mutate({
                agentId: unnamedAgentId,
                url: echoUrl,
              });
              body = result.body;
              return result.status;
            } catch {
              return 0;
            }
          },
          {
            timeout: 60_000,
            intervals: [3_000],
            message: "the request naming no connection did not answer 200",
          },
        )
        .toBe(200);
      expect(
        body,
        "a request naming no connection carried the credential",
      ).not.toContain(sentinel);
    });
  } finally {
    await test.step("remove the agent and wake the suite's agent", async () => {
      await deleteAgentIfPresent(api, UNNAMED_AGENT);
      await wakeAgent(api, agentName);
    });
  }
});
