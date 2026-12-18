import { expect, test } from "@playwright/test";

import { waitForAgentIdRunning } from "../../lib/agents.js";
import { createApiClient } from "../../lib/api-client.js";
import { acceptTerms, getAccessToken } from "../../lib/auth.js";
import {
  AGENT_NS,
  kubectl,
  kubectlOrEmpty,
  podField,
  podIsReady,
  RELEASE,
  RELEASE_NS,
} from "../../lib/cluster.js";
import { harnessName } from "../../lib/fixtures.js";

const agentName = "e2e-gateway-wedge";
const deadSecret = "platform-conn-deleted";
const templateHashAnnotation = "agent-platform.ai/statefulset-template";
const staleRenderHash = "stale-render";

function statefulSetField(name: string, jsonpath: string): string {
  return kubectlOrEmpty(
    "-n",
    AGENT_NS,
    "get",
    "sts",
    name,
    "-o",
    `jsonpath={${jsonpath}}`,
  );
}

function agentConditionStatus(agent: string, type: string): string {
  return kubectl(
    "-n",
    RELEASE_NS,
    "exec",
    "platform-postgres-0",
    "--",
    "psql",
    "-U",
    "platform",
    "-d",
    "platform",
    "-tAc",
    `select status from control.agent_conditions where agent_id = '${agent}' and type = '${type}'`,
  ).trim();
}

function podEvents(name: string): string {
  return kubectlOrEmpty(
    "-n",
    AGENT_NS,
    "get",
    "events",
    "--field-selector",
    `involvedObject.name=${name}`,
    "-o",
    "custom-columns=REASON:.reason,MSG:.message",
    "--no-headers",
  );
}

function deleteAgentRow(name: string): void {
  kubectlOrEmpty(
    "-n",
    RELEASE_NS,
    "exec",
    "platform-postgres-0",
    "--",
    "psql",
    "-U",
    "platform",
    "-d",
    "platform",
    "-c",
    `delete from control.agents where id = '${name}'`,
  );
}

function scaleController(replicas: 0 | 1): void {
  const selector = `app.kubernetes.io/instance=${RELEASE},app.kubernetes.io/component=controller`;
  kubectl(
    "-n",
    RELEASE_NS,
    "scale",
    "deploy",
    "-l",
    selector,
    `--replicas=${replicas}`,
  );
  if (replicas === 0) {
    kubectlOrEmpty(
      "-n",
      RELEASE_NS,
      "wait",
      "--for=delete",
      "pod",
      "-l",
      selector,
      "--timeout=60s",
    );
  }
}

test("a gateway wedged on a deleted credential Secret heals itself (#2817)", async () => {
  test.setTimeout(900_000);

  const token = await getAccessToken();
  const api = createApiClient(token);
  await acceptTerms(api);

  let agentId = "";
  let wedgedRev = "";
  try {
    await test.step("create an agent with a healthy gateway", async () => {
      const created = await api.agents.create.mutate({
        name: agentName,
        templateId: harnessName,
      });
      agentId = created.id;
      await waitForAgentIdRunning(api, agentId);
    });

    const gw = `${agentId}-gateway`;
    await expect
      .poll(() => podIsReady(`${gw}-0`), {
        timeout: 180_000,
        intervals: [2_000],
        message: "gateway pod never became ready",
      })
      .toBe(true);

    await test.step("wedge the gateway on a Secret that does not exist, as a stale render writes it", async () => {
      scaleController(0);
      kubectl(
        "-n",
        AGENT_NS,
        "patch",
        "sts",
        gw,
        "--type=json",
        "-p",
        JSON.stringify([
          {
            op: "add",
            path: `/metadata/annotations/${templateHashAnnotation.replace("/", "~1")}`,
            value: staleRenderHash,
          },
          {
            op: "add",
            path: "/spec/template/spec/volumes/-",
            value: {
              name: `cred-${deadSecret}`,
              secret: { secretName: deadSecret },
            },
          },
          {
            op: "add",
            path: "/spec/template/spec/containers/0/volumeMounts/-",
            value: {
              name: `cred-${deadSecret}`,
              mountPath: `/etc/envoy/credentials/cred-${deadSecret}`,
              readOnly: true,
            },
          },
        ]),
      );

      await expect
        .poll(() => podField(`${gw}-0`, ".status.phase"), {
          timeout: 180_000,
          intervals: [2_000],
          message: "gateway pod never wedged on the missing Secret",
        })
        .toBe("Pending");
      await expect
        .poll(() => podEvents(`${gw}-0`), {
          timeout: 60_000,
          intervals: [2_000],
          message: "no FailedMount event on the wedged pod",
        })
        .toContain("FailedMount");

      wedgedRev = podField(
        `${gw}-0`,
        ".metadata.labels.controller-revision-hash",
      );
      expect(wedgedRev).not.toBe("");
    });

    await test.step("the controller corrects the desired state", async () => {
      scaleController(1);
      await expect
        .poll(
          () => statefulSetField(gw, ".spec.template.spec.volumes[*].name"),
          {
            timeout: 180_000,
            intervals: [2_000],
            message: "desired template kept the dead Secret reference",
          },
        )
        .not.toContain(deadSecret);
    });

    await test.step("the gateway recovers without operator intervention", async () => {
      await expect
        .poll(() => podIsReady(`${gw}-0`), {
          timeout: 300_000,
          intervals: [3_000],
          message: "wedged gateway never recovered",
        })
        .toBe(true);
      expect(
        podField(`${gw}-0`, ".metadata.labels.controller-revision-hash"),
      ).not.toBe(wedgedRev);
      await expect
        .poll(() => agentConditionStatus(agentId, "Ready"), {
          timeout: 120_000,
          intervals: [2_000],
          message: "agent Ready condition never recovered",
        })
        .toBe("True");
    });
  } finally {
    try {
      scaleController(1);
    } catch {}
    if (agentId) {
      try {
        await api.agents.delete.mutate({ id: agentId });
      } catch {
        deleteAgentRow(agentId);
      }
    }
  }
});
