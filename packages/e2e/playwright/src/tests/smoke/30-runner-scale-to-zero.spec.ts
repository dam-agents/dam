// TEST_OVERVIEW: an owner's machines run on one VM runner pod, and the
// TEST_OVERVIEW: controller scales that pod's Deployment to zero once every
// TEST_OVERVIEW: agent of the owner is asleep and their last activity is older than the
// TEST_OVERVIEW: install's `virtualization.runner.idleScaleDown`, 30 s in this
// TEST_OVERVIEW: lane. The owner's claim, credentials and Service stay, so a woken
// TEST_OVERVIEW: machine boots a fresh pod on the disks it left and its HOME reads
// TEST_OVERVIEW: back as it was, and nothing the owner wrote is lost with the pod.
// TEST_OVERVIEW: The spec signs in as an account of its own, because the
// TEST_OVERVIEW: scale-down waits for every Agent of the owner to be asleep, and it
// TEST_OVERVIEW: wakes its machine from the chat in the browser, as a person does,
// TEST_OVERVIEW: measuring the stages of that cold wake. It then deletes the Agent
// TEST_OVERVIEW: while the runner is still at zero, which the controller has to
// TEST_OVERVIEW: scale the runner up for, and proves a new Agent of the same name
// TEST_OVERVIEW: gets no HOME of the deleted one's.
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

import { baseUrl, scaleToZeroUser } from "../../config.js";
import {
  chatInput,
  deleteAgentIfPresent,
  leaveNoAssistant,
  sendMessageToAgent,
  setMockAgentReply,
} from "../../lib/agents.js";
import {
  type ApiClient,
  createRefreshingApiClient,
} from "../../lib/api-client.js";
import { acceptTerms, loginViaUi } from "../../lib/auth.js";
import {
  createAgentOn,
  expectHomeFile,
  readHomeFile,
  refreshingToken,
  runnerPod,
  runnerReplicas,
  waitAgentState,
  writeHomeFile,
} from "../../lib/backend.js";
import { podIsReady } from "../../lib/cluster.js";
import { harnessName } from "../../lib/fixtures.js";

test.describe.configure({ mode: "serial" });

const AGENT = "e2e-runner-scale-to-zero";
const markerPath = "e2e-scale-to-zero-marker.txt";
const freshPath = "e2e-scale-to-zero-fresh.txt";
const marker = `home-survives-${randomUUID()}`;
const prompt = "hello-after-cold-wake";
const reply = "scale-to-zero-reply";
// UNIT_BOUNDARY_DESCRIPTION: how long one stage of a cold wake may take: the pod's creation and its readiness, the agent behind it, and the reply to the chat. A boot the lane measured took seconds, and the bound is generous on purpose, since it fails only a wake that never happened.
const STAGE_MS = 240_000;
// UNIT_BOUNDARY_DESCRIPTION: how long the scale-down may take once the last machine of the owner is asleep: the controller scales the runner down as soon as the owner has been idle for the threshold, and requeues that check itself when the wait is under five minutes, so 30 s of this lane costs about that. The bound also covers the drift pass every five minutes, which catches a requeue the controller did not take.
const SCALE_DOWN_MS = 420_000;

let api: ApiClient;
const token = refreshingToken(scaleToZeroUser);
let agentId = "";

/**
 * UNIT_BOUNDARY_DESCRIPTION: waits for a stage of the cold wake and answers when
 * it was reached, so the stages of one wake can be told apart in the run's log. It
 * polls rather than watches: every stage is a state of an object that exists, and
 * a read that found it is the same read that says when it did. A stage never
 * reached fails, naming itself and the window it missed.
 */
async function until(
  read: () => boolean | Promise<boolean>,
  what: string,
  {
    every = 1_000,
    within = STAGE_MS,
  }: { every?: number; within?: number } = {},
): Promise<number> {
  const deadline = Date.now() + within;
  for (;;) {
    if (await read()) return Date.now();
    if (Date.now() > deadline)
      throw new Error(`${what} within ${Math.round(within / 1_000)} s`);
    await new Promise((resolve) => setTimeout(resolve, every));
  }
}

// UNIT_BOUNDARY_DESCRIPTION: the owner's runner once it is at zero and gone: the Deployment's replicas are the controller's decision, and the pod's absence is the state a wake then has to leave. Both are waited for, since a Deployment that was just scaled writes its replicas before its pod has finished deleting.
async function untilRunnerAtZero(): Promise<number> {
  const at = await until(
    () => runnerReplicas(agentId) === "0",
    "the runner never scaled to zero",
    {
      every: 5_000,
      within: SCALE_DOWN_MS,
    },
  );
  await until(
    () => runnerPod(agentId) === "",
    "the scaled-down runner kept a pod",
  );
  return at;
}

test.beforeAll(async () => {
  test.setTimeout(600_000);
  api = createRefreshingApiClient(token);
  await acceptTerms(api);
  // UNIT_BOUNDARY_DESCRIPTION: accepting the Terms makes the account an assistant, whose machine stays awake, and an owner with an awake Agent is never idle, so its runner would never scale down.
  await leaveNoAssistant(api);
  await deleteAgentIfPresent(api, AGENT);
  // UNIT_BOUNDARY_DESCRIPTION: the chat in the browser sends only on a machine whose Agent was granted a model provider, and a new Agent is granted the owner's providers when it is created, so the account's provider is connected first. The mock harness answers from its script and never calls it, so a dummy key is all it needs.
  if (
    !(await api.connections.list.query()).some(
      (connection) => connection.templateId === "openai",
    )
  )
    await api.connections.create.mutate({
      templateId: "openai",
      name: "openai",
      authKind: "header",
      value: "sk-e2e-dummy-key",
    });
  agentId = await createAgentOn(api, AGENT, harnessName);
  await waitAgentState(api, agentId, "running");
  await writeHomeFile(token, agentId, markerPath, marker);
  await expectHomeFile(token, agentId, markerPath, marker, {
    timeoutMs: 60_000,
  });
});

test.afterAll(async () => {
  if (agentId) await api.agents.delete.mutate({ id: agentId }).catch(() => {});
});

// TEST_SCENARIO: a machine that is asleep while its owner's runner is at zero is woken from the chat, and the wake must bring the runner back with the machine's disk: the pod is new, so nothing of the owner's may have lived only in it. The stages are logged, since a cold wake that took a minute is the cost the threshold buys, and a wake that never finishes is what the case fails on. HOME is the one path a machine persists, and the runner's claim outlives the pod, so the file written before the sleep must read back after the boot.
test("the chat wakes a machine whose owner's runner is at zero, and HOME survives it", async ({
  page,
}) => {
  test.setTimeout(1_200_000);
  test.skip(
    !runnerReplicas(agentId),
    "the Mac's host runner runs outside the cluster and never scales down",
  );
  await loginViaUi(page, scaleToZeroUser);
  const before = runnerPod(agentId);
  expect(before, "no runner pod hosts the agent before it sleeps").not.toBe("");
  const sleptAt = Date.now();
  await api.agents.sleep.mutate({ id: agentId });
  await waitAgentState(api, agentId, "hibernated");
  const zeroedAt = await untilRunnerAtZero();
  console.log(
    `[e2e] the owner's runner was at zero ${Math.round((zeroedAt - sleptAt) / 1_000)} s after its last machine slept`,
  );

  const wokeAt = Date.now();
  await page.goto(`${baseUrl}/chat/${encodeURIComponent(agentId)}`);
  const podAt = await until(
    () => runnerPod(agentId) !== "",
    "no runner pod was created for the wake",
  );
  const readyAt = await until(() => {
    const pod = runnerPod(agentId);
    return pod !== "" && podIsReady(pod);
  }, "the waking runner pod never became ready");
  const runningAt = await until(async () => {
    const { state } = await api.agents.get.query({ id: agentId });
    return state === "running";
  }, "the agent never reached running after the wake");
  expect(
    runnerPod(agentId),
    "the wake must boot a pod of its own, not reuse the pod the runner had before it was scaled to zero",
  ).not.toBe(before);
  await setMockAgentReply(api, agentId, reply);
  await expect(chatInput(page)).toBeVisible({ timeout: 120_000 });
  await sendMessageToAgent(page, prompt);
  await expect(page.getByText(reply)).toBeVisible({ timeout: STAGE_MS });
  const repliedAt = Date.now();
  const stages = (at: number) => `${Math.round((at - wokeAt) / 1_000)} s`;
  console.log(
    `[e2e] the cold wake: request, then a runner pod at ${stages(podAt)}, ready at ${stages(readyAt)}, the agent running at ${stages(runningAt)}, the reply at ${stages(repliedAt)}`,
  );
  await expectHomeFile(token, agentId, markerPath, marker, {
    timeoutMs: 120_000,
  });
});

// TEST_SCENARIO: deleting an Agent whose runner is at zero must still remove the machine's disk, and the controller reaches the disk only by scaling the runner up for it. A new Agent of the same name is a machine of its own, so it must not find the deleted one's HOME: a file of the old HOME that reads back is the disk that never went, which the owner pays for forever.
test("deleting an agent while its owner's runner is at zero leaves no HOME behind", async () => {
  test.setTimeout(1_200_000);
  test.skip(
    !runnerReplicas(agentId),
    "the Mac's host runner runs outside the cluster and never scales down",
  );
  await api.agents.sleep.mutate({ id: agentId });
  await waitAgentState(api, agentId, "hibernated");
  await untilRunnerAtZero();
  const deletedAt = Date.now();
  const deletedId = agentId;
  agentId = "";
  await api.agents.delete.mutate({ id: deletedId });
  const goneAt = await until(
    async () =>
      !(await api.agents.list.query()).some((agent) => agent.id === deletedId),
    "the agent whose runner was at zero was never deleted",
    { every: 5_000 },
  );
  console.log(
    `[e2e] the agent whose runner was at zero was deleted ${Math.round((goneAt - deletedAt) / 1_000)} s after the delete`,
  );
  agentId = await createAgentOn(api, AGENT, harnessName);
  await waitAgentState(api, agentId, "running");
  await writeHomeFile(token, agentId, freshPath, marker);
  await expectHomeFile(token, agentId, freshPath, marker, {
    timeoutMs: 60_000,
  });
  const found = await readHomeFile(token, agentId, markerPath).catch(
    (error: Error) => `unreadable: ${error.message}`,
  );
  expect(
    found,
    `the new agent named ${AGENT} read the deleted agent's ${markerPath} back`,
  ).not.toBe(marker);
});
