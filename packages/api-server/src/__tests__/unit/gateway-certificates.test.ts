// TEST_OVERVIEW: the certificate endpoint a Restricted Agent's gateway asks for a serving certificate per host name. The suite runs the real gRPC server and a real signing authority over a throwaway intermediate, and reads the answer as a TLS client would: the leaf is for the asked name only, is no CA, and verifies against the intermediate that follows it. It also holds the refusals: an Agent that is not restricted, a name that is no plain host name, and a name past the Agent's cap get no answer.
import { createPrivateKey, X509Certificate } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as grpc from "@grpc/grpc-js";
import "reflect-metadata";
import * as x509 from "@peculiar/x509";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startExtAuthzGrpcApp } from "../../apps/ext-authz/grpc.js";
import {
  certifiableHostName,
  createCertificateIssuer,
  createFileSigningAuthority,
} from "../../modules/gateway-certificates/index.js";
import {
  Secret,
  SecretDiscoveryServiceService,
  type DiscoveryRequest,
  type DiscoveryResponse,
} from "../../proto-gen/secret_discovery.gen.js";

const SECRET_TYPE_URL =
  "type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.Secret";
const MAX_NAMES = 2;
/* UNIT_BOUNDARY_DESCRIPTION: a key identifier no one would derive from the key, as an issuer with its own derivation writes. */
const INTERMEDIATE_KEY_ID = "00112233445566778899aabbccddeeff00112233";

type SecretsClient = grpc.Client & {
  streamSecrets(): grpc.ClientDuplexStream<DiscoveryRequest, DiscoveryResponse>;
};

function pemOf(label: string, der: ArrayBuffer): string {
  const body =
    Buffer.from(der)
      .toString("base64")
      .match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${body.join("\n")}\n-----END ${label}-----\n`;
}

async function throwawayIntermediate(dir: string) {
  const keys = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const certificate = await x509.X509CertificateGenerator.createSelfSigned({
    name: "CN=test gateway intermediate",
    keys,
    notBefore: new Date(Date.now() - 60_000),
    notAfter: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.SubjectKeyIdentifierExtension(INTERMEDIATE_KEY_ID),
    ],
  });
  const certPath = join(dir, "tls.crt");
  const keyPath = join(dir, "tls.key");
  await writeFile(certPath, certificate.toString("pem"));
  await writeFile(
    keyPath,
    pemOf(
      "PRIVATE KEY",
      await crypto.subtle.exportKey("pkcs8", keys.privateKey),
    ),
  );
  return { certPath, keyPath, pem: certificate.toString("pem") };
}

describe("the host name a gateway certificate may carry", () => {
  // TEST_SCENARIO: the name is the agent's own text, so only a plain DNS host name passes. An IP address, a wildcard, a single label, an uppercase or over-long name, and a name of the cluster's own are all refused, so no certificate stands for a platform service or for more than one host.
  it("passes a plain host name and refuses everything else", () => {
    expect(certifiableHostName("api.github.com")).toBe("api.github.com");
    expect(certifiableHostName("xn--bcher-kva.example")).toBe(
      "xn--bcher-kva.example",
    );
    for (const name of [
      "",
      "localhost",
      "10.0.0.1",
      "*.github.com",
      "API.github.com",
      "a_b.example.com",
      "-a.example.com",
      "a..example.com",
      "example.com.",
      "platform-apiserver.default.svc",
      "platform-apiserver.default.svc.cluster.local",
      "app.localhost",
      `${"a".repeat(64)}.example.com`,
      `${"a.".repeat(127)}com`,
      "example.com\nX: y",
    ])
      expect(certifiableHostName(name), JSON.stringify(name)).toBeNull();
  });
});

describe("the certificate endpoint", () => {
  let dir = "";
  let intermediatePem = "";
  let stop: ((deadlineMs: number) => Promise<void>) | undefined;
  let port = 0;
  const clients: grpc.Client[] = [];

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "gateway-certificates-"));
    const intermediate = await throwawayIntermediate(dir);
    intermediatePem = intermediate.pem;
    const app = await startExtAuthzGrpcApp({
      port: 0,
      holdSeconds: 30,
      releaseName: "rel",
      gate: { gateRequest: async () => "allow" },
      spend: {
        callStarted: async () => {},
        record: async () => {},
        recordPlatformSearch: async () => {},
        settleUnrecordedCalls: async () => {},
        bookStampedCalls: async () => {},
      },
      certificates: createCertificateIssuer({
        isRestricted: async (agentId) => agentId !== "helper",
        authority: createFileSigningAuthority(intermediate),
        maxNamesPerAgent: MAX_NAMES,
      }),
    });
    stop = app.stop;
    port = app.port;
  });

  afterAll(async () => {
    for (const client of clients) client.close();
    await stop?.(0);
    await rm(dir, { recursive: true, force: true });
  });

  /* UNIT_BOUNDARY_DESCRIPTION: asks as the gateway of one Agent does, one stream for one name, and gives the Secret the endpoint answers with, or null when it stays silent for the wait. */
  async function ask(agentId: string, name: string, waitMs = 400) {
    const Client = grpc.makeGenericClientConstructor(
      SecretDiscoveryServiceService,
      "SecretDiscoveryService",
    );
    const client = new Client(
      `127.0.0.1:${port}`,
      grpc.credentials.createInsecure(),
      { "grpc.default_authority": `rel-extauthz-${agentId}` },
    ) as unknown as SecretsClient;
    clients.push(client);
    const stream = client.streamSecrets();
    const answer = new Promise<Secret | null>((resolve) => {
      const quiet = setTimeout(() => resolve(null), waitMs);
      stream.on("data", (response: DiscoveryResponse) => {
        clearTimeout(quiet);
        expect(response.typeUrl).toBe(SECRET_TYPE_URL);
        expect(response.resources).toHaveLength(1);
        expect(response.resources[0]!.typeUrl).toBe(SECRET_TYPE_URL);
        resolve(Secret.decode(response.resources[0]!.value));
      });
      stream.on("error", () => resolve(null));
    });
    stream.write({
      versionInfo: "",
      resourceNames: [name],
      typeUrl: SECRET_TYPE_URL,
      responseNonce: "",
      errorDetail: undefined,
    });
    const secret = await answer;
    stream.cancel();
    return secret;
  }

  // TEST_SCENARIO: the sandbox trusts only the root, so the gateway must present the leaf with the intermediate after it, and the leaf must be what a client accepts for that one host: signed by the intermediate and pointing at the identifier the intermediate carries, which a client compares when it builds the chain, valid now, for the asked name and no other, not a CA, with a key that matches it.
  it("answers a Restricted Agent's gateway with a leaf for the name and the intermediate after it", async () => {
    const secret = await ask("vault", "api.github.com", 5000);

    expect(secret?.name).toBe("api.github.com");
    const chain = Buffer.from(
      secret!.tlsCertificate!.certificateChain!.inlineBytes,
    ).toString();
    const blocks =
      chain.match(
        /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g,
      ) ?? [];
    expect(blocks).toHaveLength(2);
    const leaf = new X509Certificate(blocks[0]!);
    const intermediate = new X509Certificate(intermediatePem);
    expect(new X509Certificate(blocks[1]!).fingerprint256).toBe(
      intermediate.fingerprint256,
    );
    expect(leaf.verify(intermediate.publicKey)).toBe(true);
    expect(leaf.checkIssued(intermediate)).toBe(true);
    expect(leaf.ca).toBe(false);
    expect(
      new x509.X509Certificate(blocks[0]!).getExtension(
        x509.AuthorityKeyIdentifierExtension,
      )?.keyId,
    ).toBe(INTERMEDIATE_KEY_ID);
    expect(leaf.subjectAltName).toBe("DNS:api.github.com");
    expect(leaf.checkHost("api.github.com")).toBe("api.github.com");
    expect(leaf.checkHost("github.com")).toBeUndefined();
    expect(new Date(leaf.validFrom).getTime()).toBeLessThan(Date.now());
    expect(new Date(leaf.validTo).getTime()).toBeGreaterThan(Date.now());
    const key = Buffer.from(
      secret!.tlsCertificate!.privateKey!.inlineBytes,
    ).toString();
    expect(leaf.checkPrivateKey(createPrivateKey(key))).toBe(true);
  });

  // TEST_SCENARIO: only a Restricted Agent's gateway decrypts hosts no Connection names, so the gateway of an ordinary Agent gets no certificate, even for a good name.
  it("stays silent for an Agent that is not restricted", async () => {
    expect(await ask("helper", "api.github.com")).toBeNull();
  });

  // TEST_SCENARIO: a name of the cluster's own must never get a certificate, or the agent's gateway could stand for a platform service.
  it("stays silent for a name that is no plain host name", async () => {
    expect(await ask("vault", "platform-apiserver.default.svc")).toBeNull();
  });

  // TEST_SCENARIO: an agent that invents names must not make the server sign without end. Past the cap a new name gets nothing, a name already counted is still signed, and another Agent's count is its own.
  it("signs for a bounded number of different names per Agent", async () => {
    expect(await ask("ledger", "a.example.com", 5000)).not.toBeNull();
    expect(await ask("ledger", "b.example.com", 5000)).not.toBeNull();
    expect(await ask("ledger", "c.example.com")).toBeNull();
    expect(await ask("ledger", "a.example.com", 5000)).not.toBeNull();
    expect(await ask("other", "c.example.com", 5000)).not.toBeNull();
  });
});
