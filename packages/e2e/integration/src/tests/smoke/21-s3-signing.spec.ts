// TEST_OVERVIEW: A sigv4 Connection is re-signed at the gateway, and only when the request names it. The agent holds the Connection's placeholder as its access key ID (an AWS profile named after the Connection, AWS_PROFILE pointing at it). A request whose SigV4 Credential carries that placeholder reaches the public echo signed with the real key ID from the Connection's Secret and a fresh signature over an unsigned payload; a request carrying a foreign key ID on the same host arrives byte-for-byte as sent. Rotating the key pair changes the key ID the next request is signed with within seconds, without any restart. The e2e api-server accepts any key pair at create and rotation, since the echo is not an S3 endpoint.
import { expect, test } from "@playwright/test";
import {
  AWS_PROFILE_ENV,
  awsProfileSlug,
  connectionEgressPlaceholder,
  S3_COMPATIBLE_TEMPLATE_ID,
} from "api-server-api";

import { expectAgentEnv, wakeAgent } from "../../lib/agents.js";
import { type ApiClient, createApiClient } from "../../lib/api-client.js";
import { getAccessToken } from "../../lib/auth.js";
import { agentName, connectionHost, echoUrl } from "../../lib/fixtures.js";

const s3ConnectionName = "e2e-s3-storage";
const region = "e2e-region-1";
const sentinelKeyId = "AKIAE2ESENTINEL7F3A9C1";
const rotatedKeyId = "AKIAE2EROTATED4B2D8E0";
const foreignKeyId = "AKIAE2EFOREIGN00000000";
const dummySignature = "e2e-dummy-signature";

type EchoedHeaders = Record<string, string>;

type Answer =
  | { kind: "answered"; headers: EchoedHeaders }
  | { kind: "status"; status: number }
  | { kind: "unreadable" }
  | { kind: "failed"; error: string };

type Echo = Answer & { seconds: number };

const fetches: {
  startedAt: string;
  seconds: number | null;
  outcome: string;
}[] = [];

test.afterEach(async () => {
  await test.info().attach("fetches.json", {
    body: JSON.stringify(fetches, null, 2),
    contentType: "application/json",
  });
});

function amzDate(): string {
  return new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
}

function sigv4Headers(keyId: string, date: string): Record<string, string> {
  return {
    authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${date.slice(0, 8)}/${region}/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=${dummySignature}`,
    "x-amz-date": date,
  };
}

function signedWith(keyId: string): RegExp {
  return new RegExp(
    `^AWS4-HMAC-SHA256 Credential=${keyId}/\\d{8}/${region}/s3/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$`,
  );
}

function keyIdOf(authorization: string): string | undefined {
  return /^AWS4-HMAC-SHA256 Credential=([^/,\s]+)\//.exec(authorization)?.[1];
}

function headersOf(body: string): EchoedHeaders | undefined {
  let echoed: unknown;
  try {
    echoed = JSON.parse(body);
  } catch {
    return undefined;
  }
  const headers = (echoed as { headers?: unknown } | null)?.headers;
  if (typeof headers !== "object" || headers === null) return undefined;
  return Object.fromEntries(
    Object.entries(headers).map(([name, values]) => [
      name.toLowerCase(),
      Array.isArray(values) ? values.join(", ") : String(values),
    ]),
  );
}

async function requestEcho(
  api: ApiClient,
  agentId: string,
  headers: Record<string, string>,
): Promise<Answer> {
  let answer: { status: number; body: string };
  try {
    answer = await api.e2e.performFetch.mutate({
      agentId,
      url: echoUrl,
      headers,
    });
  } catch (err) {
    return {
      kind: "failed",
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (answer.status !== 200) return { kind: "status", status: answer.status };
  const echoed = headersOf(answer.body);
  return echoed
    ? { kind: "answered", headers: echoed }
    : { kind: "unreadable" };
}

function summarize(answer: Answer): string {
  switch (answer.kind) {
    case "failed":
      return `no answer: ${answer.error}`;
    case "status":
      return `status ${answer.status}`;
    case "unreadable":
      return "status 200 with a body the spec cannot read";
    case "answered": {
      const authorization = answer.headers.authorization;
      if (authorization === undefined) return "no signature";
      const keyId = keyIdOf(authorization);
      return keyId === undefined
        ? "not a SigV4 signature"
        : `signed with ${keyId}`;
    }
  }
}

async function fetchEcho(
  api: ApiClient,
  agentId: string,
  headers: Record<string, string>,
): Promise<Echo> {
  const started = new Date();
  const record = {
    startedAt: started.toISOString(),
    seconds: null as number | null,
    outcome: "still waiting when the test ended",
  };
  fetches.push(record);
  const answer = await requestEcho(api, agentId, headers);
  const seconds = (Date.now() - started.getTime()) / 1000;
  record.seconds = seconds;
  record.outcome = summarize(answer);
  if (seconds >= 5)
    console.log(
      `[21-s3-signing] a fetch started at ${record.startedAt} took ${seconds.toFixed(1)} s: ${record.outcome}`,
    );
  return { ...answer, seconds };
}

function describeEcho(echo: Echo, keyId: string): string {
  switch (echo.kind) {
    case "failed":
      return `no answer after ${echo.seconds.toFixed(1)} s: ${echo.error}`;
    case "status":
      return `the echo answered status ${echo.status}`;
    case "unreadable":
      return "the echo answered status 200 with a body that holds no headers the spec can read";
    case "answered": {
      const authorization = echo.headers.authorization;
      if (authorization === undefined)
        return "the echo answered, but the request it saw carried no signature";
      if (signedWith(keyId).test(authorization)) return authorization;
      const seen = keyIdOf(authorization);
      if (seen === undefined)
        return `the request carried an authorization that is not a SigV4 signature: ${authorization}`;
      return seen === keyId
        ? `signed with ${keyId}, but the signature is malformed: ${authorization}`
        : `signed with ${seen}, not ${keyId}: ${authorization}`;
    }
  }
}

async function pollSignedWith(
  api: ApiClient,
  agentId: string,
  placeholder: string,
  keyId: string,
  message: string,
  timeout = 180_000,
): Promise<EchoedHeaders> {
  let last: Echo | undefined;
  await expect
    .poll(
      async () => {
        last = await fetchEcho(
          api,
          agentId,
          sigv4Headers(placeholder, amzDate()),
        );
        return describeEcho(last, keyId);
      },
      { timeout, intervals: [3_000], message },
    )
    .toMatch(signedWith(keyId));
  return (last as Extract<Echo, { kind: "answered" }>).headers;
}

test("sigv4 connection: addressed requests are re-signed, foreign ones pass unchanged", async () => {
  test.setTimeout(300_000);

  const token = await getAccessToken();
  const api = createApiClient(token);
  const agentId = await wakeAgent(api, agentName);

  let connectionId = "";

  await test.step("create the S3 connection on the echo host and grant it", async () => {
    for (const c of await api.connections.list.query()) {
      if (c.name === s3ConnectionName)
        await api.connections.delete.mutate({ id: c.id });
    }

    ({ id: connectionId } = await api.connections.create.mutate({
      templateId: S3_COMPATIBLE_TEMPLATE_ID,
      authKind: "sigv4",
      name: s3ConnectionName,
      endpoint: `https://${connectionHost}`,
      region,
      accessKeyId: sentinelKeyId,
      secretAccessKey: "e2e-dummy-secret-key-1",
    }));

    const current = await api.connections.getAgentConnections.query({
      agentId,
    });
    await api.connections.setAgentConnections.mutate({
      agentId,
      connectionIds: [
        ...current.connections.map((c) => c.connectionId),
        connectionId,
      ],
    });
  });

  const placeholder = connectionEgressPlaceholder(connectionId);

  await test.step("profile rail: AWS_PROFILE names the connection", async () => {
    await expectAgentEnv(
      api,
      agentId,
      AWS_PROFILE_ENV,
      awsProfileSlug(s3ConnectionName),
      `env ${AWS_PROFILE_ENV} did not converge to the connection's profile`,
      30_000,
    );
  });

  await test.step("addressed: the echo sees the real key ID and a fresh signature", async () => {
    const signed = await pollSignedWith(
      api,
      agentId,
      placeholder,
      sentinelKeyId,
      "echo endpoint did not return a request signed with the sentinel key ID",
    );
    expect(signed.authorization).not.toContain(placeholder);
    expect(signed.authorization).not.toContain(dummySignature);
    expect(signed["x-amz-content-sha256"]).toBe("UNSIGNED-PAYLOAD");
  });

  await test.step("foreign: a request naming another key ID passes unchanged", async () => {
    const sent = sigv4Headers(foreignKeyId, amzDate());
    let last: EchoedHeaders | undefined;
    await expect
      .poll(
        async () => {
          const echo = await fetchEcho(api, agentId, sent);
          if (echo.kind !== "answered") return describeEcho(echo, foreignKeyId);
          last = echo.headers;
          return last.authorization ?? "";
        },
        {
          timeout: 60_000,
          intervals: [3_000],
          message: "echo endpoint did not return the foreign request",
        },
      )
      .toBe(sent.authorization);
    expect(last!["x-amz-date"]).toBe(sent["x-amz-date"]);
    expect(last!["x-amz-content-sha256"]).toBeUndefined();
  });

  await test.step("rotation: the next request is signed with the new key ID", async () => {
    await api.connections.update.mutate({
      id: connectionId,
      accessKeyId: rotatedKeyId,
      secretAccessKey: "e2e-dummy-secret-key-2",
    });
    await pollSignedWith(
      api,
      agentId,
      placeholder,
      rotatedKeyId,
      "echo endpoint did not return a request signed with the rotated key ID",
      30_000,
    );
  });

  await test.step("clean up the S3 connection", async () => {
    await api.connections.delete.mutate({ id: connectionId });
  });
});
