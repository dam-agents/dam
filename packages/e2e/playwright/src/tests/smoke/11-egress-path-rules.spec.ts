import { expect, test } from "@playwright/test";
import { E2E_PERFORM_FETCH_MAX_TIMEOUT_MS } from "api-server-api";

import { openAgentChat, waitForAgentRunning } from "../../lib/agents.js";
import { type ApiClient, createApiClient } from "../../lib/api-client.js";
import { getAccessToken } from "../../lib/auth.js";
import { kubectlLarge, RELEASE, RELEASE_NS } from "../../lib/cluster.js";
import { agentName } from "../../lib/fixtures.js";

const host = "postman-echo.com";
const allowedUrl = `https://${host}/status/204`;
const uncoveredUrl = `https://${host}/get`;
const stillGatedUrl = `https://${host}/headers`;
const chatAnsweredPath = "/ip";

// UNIT_BOUNDARY_DESCRIPTION: how long a request held for an approval that the test answers in the chat waits for its answer: the longest a performFetch may wait. The hold spans opening the conversation and the click, which take tens of seconds on a loaded cluster; the mock's own 15 s bound would end the request first and read as no answer. Every wait of the test while the request is held shares this one deadline, so no wait outlives the request.
const HELD_FETCH_MS = E2E_PERFORM_FETCH_MAX_TIMEOUT_MS;

// UNIT_BOUNDARY_DESCRIPTION: whether an api-server pod logged that a request joined the held approval `approvalId`: the gateway's `egress.hold` line with `joined: true`. The release API shows no count of the requests that wait on one approval, so this line is what says a retry waits on the same hold rather than one of its own. A read that fails answers false, so the caller keeps polling.
function holdJoined(approvalId: string): boolean {
  let out: string;
  try {
    out = kubectlLarge(
      "-n",
      RELEASE_NS,
      "logs",
      "-l",
      `app.kubernetes.io/instance=${RELEASE},app.kubernetes.io/component=apiserver`,
      "-c",
      "apiserver",
      "--since=10m",
      "--tail=-1",
    );
  } catch {
    return false;
  }
  return out.split("\n").some((line) => {
    try {
      const entry = JSON.parse(line) as {
        msg?: string;
        correlationId?: string;
        detail?: { joined?: boolean };
      };
      return (
        entry.msg === "egress.hold" &&
        entry.correlationId === approvalId &&
        entry.detail?.joined === true
      );
    } catch {
      return false;
    }
  });
}

async function fetchStatus(
  api: ApiClient,
  agentId: string,
  url: string,
  timeoutMs?: number,
): Promise<number> {
  try {
    return (await api.e2e.performFetch.mutate({ agentId, url, timeoutMs }))
      .status;
  } catch {
    return 0;
  }
}

test("path-scoped HTTPS rules are enforced and approvals stay narrow", async ({
  page,
}) => {
  test.setTimeout(300_000);

  const token = await getAccessToken();
  const api = createApiClient(token);
  const agentId = await waitForAgentRunning(api, agentName);

  await test.step("add a narrow allow rule in the network panel", async () => {
    await page.goto(`/sandboxes/${encodeURIComponent(agentId)}/network`);
    await page.getByTestId("egress-rule-new").click();
    // TEST_SCENARIO: the old agent link opens the settings dialog, so the rule form is the second dialog; it is found by its own title.
    const dialog = page.getByRole("dialog", { name: "New rule" });
    await dialog.getByLabel("Host").fill(host);
    await dialog.getByLabel("Method").selectOption("GET");
    await dialog.getByLabel("Path").fill("/status/*");
    await dialog.getByLabel("Verdict").selectOption("allow");
    await dialog.getByRole("button", { name: "Create rule" }).click();
    await page.getByRole("button", { name: "Add and restart" }).click();
    await expect
      .poll(
        async () =>
          (await api.egressRules.listForAgent.query({ agentId })).some(
            (r) => r.host === host && r.pathPattern === "/status/*",
          ),
        { timeout: 30_000, message: "panel-created rule did not persist" },
      )
      .toBe(true);
  });

  await test.step("a request matching the rule passes without a prompt", async () => {
    await expect
      .poll(() => fetchStatus(api, agentId, allowedUrl), {
        timeout: 120_000,
        intervals: [3_000],
        message: "allowed path did not go through without approval",
      })
      .toBe(204);
  });

  await test.step("an uncovered path prompts with method+path, not the whole site", async () => {
    void api.e2e.performFetch
      .mutate({ agentId, url: uncoveredUrl })
      .catch(() => {});
    await page.goto("/");
    await page.getByTestId("side-panel-tab-approvals").click();
    const card = page
      .getByTestId("feed-approval-card")
      .filter({ hasText: `GET ${host}/get` });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.getByRole("button", { name: "More approval actions" }).click();
    await page.getByRole("menuitem", { name: "Always allow…" }).click();
  });

  await test.step("the approval unlocks exactly the approved path", async () => {
    await expect
      .poll(() => fetchStatus(api, agentId, uncoveredUrl), {
        timeout: 60_000,
        intervals: [3_000],
        message: "approved path did not unlock",
      })
      .toBe(200);
  });

  await test.step("no hidden host-wide rule was written", async () => {
    const forHost = (
      await api.egressRules.listForAgent.query({ agentId })
    ).filter((r) => r.host === host);
    expect(
      forHost.map(({ method, pathPattern, verdict }) => ({
        method,
        pathPattern,
        verdict,
      })),
    ).toEqual(
      expect.arrayContaining([
        { method: "GET", pathPattern: "/status/*", verdict: "allow" },
        { method: "GET", pathPattern: "/get", verdict: "allow" },
      ]),
    );
    expect(
      forHost.some((r) => r.method === "*" && r.pathPattern === "*"),
      "approving a narrow prompt must not write a host-wide rule",
    ).toBe(false);

    const stillGated = fetchStatus(api, agentId, stillGatedUrl);
    let held = "";
    await expect
      .poll(
        async () => {
          held =
            (await api.approvals.listForInstance.query({ agentId })).find(
              (a) =>
                a.status === "pending" &&
                a.payload.kind === "ext_authz" &&
                a.payload.path === new URL(stillGatedUrl).pathname,
            )?.id ?? "";
          return held;
        },
        {
          timeout: 30_000,
          message:
            "another path on the approved host was not held for approval",
        },
      )
      .not.toBe("");
    await api.approvals.dismiss.mutate({ id: held });
    expect(await stillGated).not.toBe(200);
  });
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: the prompt in the chat is the chat-network-approvals
 * feature's, off by default. The test below turns it on for the shared account,
 * and the file turns it off again at its end, so a later spec meets the default.
 */
async function setChatApprovals(api: ApiClient, enabled: boolean) {
  await api.features.setFlag.mutate({
    feature: "chat-network-approvals",
    enabled,
  });
}

test.afterAll(async () => {
  await setChatApprovals(createApiClient(await getAccessToken()), false);
});

test("a waiting network approval shows in the open conversation, retries included", async ({
  page,
}) => {
  test.setTimeout(300_000);

  const token = await getAccessToken();
  const api = createApiClient(token);
  const agentId = await waitForAgentRunning(api, agentName);
  const url = `https://${host}${chatAnsweredPath}`;

  await setChatApprovals(api, true);

  const waitingFor = async (path: string) =>
    (await api.approvals.listForInstance.query({ agentId })).filter(
      (a) =>
        a.status === "pending" &&
        a.payload.kind === "ext_authz" &&
        a.payload.path === path,
    );

  const earlierIds = new Set<string>();
  for (const earlier of await api.approvals.listForInstance.query({
    agentId,
    limit: 500,
  })) {
    earlierIds.add(earlier.id);
    if (earlier.status === "pending")
      await api.approvals.dismiss.mutate({ id: earlier.id });
  }
  const approvalsOfThisTest = async () =>
    (await api.approvals.listForInstance.query({ agentId, limit: 500 }))
      .filter(
        (a) =>
          !earlierIds.has(a.id) &&
          a.payload.kind === "ext_authz" &&
          a.payload.path === chatAnsweredPath,
      )
      .map((a) => a.id);

  const heldUntil = Date.now() + HELD_FETCH_MS;
  const heldLeft = () => Math.max(1, heldUntil - Date.now());
  const fetchHeld = () =>
    api.e2e.performFetch
      .mutate({ agentId, url, timeoutMs: HELD_FETCH_MS })
      .catch(() => ({ status: 0, body: "" }));
  const first = fetchHeld();
  await expect
    .poll(async () => (await waitingFor(chatAnsweredPath)).length, {
      timeout: heldLeft(),
      message: "the request was not held for approval",
    })
    .toBe(1);
  const [heldId] = await approvalsOfThisTest();
  let retryAnswered = false;
  const retry = fetchHeld().finally(() => {
    retryAnswered = true;
  });

  // TEST_SCENARIO: the retry must wait on the first request's approval before the owner answers, or an allow once would answer one request and the test would prove nothing. The api-server logs the join as `egress.hold` with `joined: true` for that approval, so the step waits for that line, and the approval is still the only one of its path.
  await test.step("the retry waits on the same approval", async () => {
    await expect
      .poll(() => holdJoined(heldId!), {
        timeout: heldLeft(),
        intervals: [1_000],
        message: "the retry did not join the held approval",
      })
      .toBe(true);
    expect(retryAnswered, "the retry was answered without waiting").toBe(false);
    expect(await approvalsOfThisTest()).toEqual([heldId]);
  });

  await test.step("a conversation opened after the hold shows the prompt", async () => {
    await openAgentChat(page, agentName, agentId, {
      cardTimeoutMs: heldLeft(),
    });
    const prompt = page
      .getByTestId("chat-egress-approval")
      .filter({ hasText: `GET ${host}${chatAnsweredPath}` });
    await expect(prompt).toBeVisible({ timeout: heldLeft() });
    expect(await waitingFor(chatAnsweredPath)).toHaveLength(1);

    await prompt
      .getByRole("button", { name: "Allow once" })
      .click({ timeout: heldLeft() });
    await expect(prompt).toBeHidden({ timeout: heldLeft() });
  });

  await test.step("an allow once in the chat sends one of the waiting requests", async () => {
    const results = [await first, await retry];
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(results.find((r) => r.status === 403)!.body).toContain(
      "was already made with that answer",
    );
    expect(await approvalsOfThisTest()).toEqual([heldId]);
    expect(await waitingFor(chatAnsweredPath)).toHaveLength(0);
  });
});
