import { createPrivateKey, randomBytes } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import "reflect-metadata";
import * as x509 from "@peculiar/x509";
import type {
  IssuedCertificate,
  SigningAuthority,
} from "../services/certificate-issuer.js";

const SERVER_AUTH = "1.3.6.1.5.5.7.3.1";
const LEAF_LIFETIME_MS = 48 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const FIRST_PEM_BLOCK =
  /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/;

interface Loaded {
  stamp: string;
  certificate: x509.X509Certificate;
  chainPem: string;
  key: CryptoKey;
  signing: { name: string; hash: string };
}

const crypto = globalThis.crypto;
const subtle = crypto.subtle;

function keyAlgorithms(pem: string): {
  der: Uint8Array<ArrayBuffer>;
  imported: RsaHashedImportParams | EcKeyImportParams;
  signing: Loaded["signing"];
} {
  const key = createPrivateKey(pem);
  const der = new Uint8Array(key.export({ type: "pkcs8", format: "der" }));
  if (key.asymmetricKeyType === "rsa")
    return {
      der,
      imported: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      signing: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    };
  const curve = key.asymmetricKeyDetails?.namedCurve;
  if (key.asymmetricKeyType === "ec" && curve === "prime256v1")
    return {
      der,
      imported: { name: "ECDSA", namedCurve: "P-256" },
      signing: { name: "ECDSA", hash: "SHA-256" },
    };
  if (key.asymmetricKeyType === "ec" && curve === "secp384r1")
    return {
      der,
      imported: { name: "ECDSA", namedCurve: "P-384" },
      signing: { name: "ECDSA", hash: "SHA-384" },
    };
  throw new Error(
    `gateway intermediate key: unsupported type ${key.asymmetricKeyType ?? "unknown"} ${curve ?? ""}`,
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the leaf's pointer to the key that signed it, copied from the identifier the intermediate carries for itself. A client that builds the chain compares the two byte for byte, and issuers derive that identifier in different ways, so one computed here from the key can differ from the intermediate's and make the client reject a good chain. An intermediate with no identifier gets no pointer, and the client matches by name. */
function authorityKeyIdentifier(
  intermediate: x509.X509Certificate,
): x509.Extension[] {
  const keyId = intermediate.getExtension(
    x509.SubjectKeyIdentifierExtension,
  )?.keyId;
  return keyId ? [new x509.AuthorityKeyIdentifierExtension(keyId)] : [];
}

function pem(label: string, der: ArrayBuffer): string {
  const body =
    Buffer.from(der)
      .toString("base64")
      .match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${body.join("\n")}\n-----END ${label}-----\n`;
}

// UNIT_BOUNDARY_DESCRIPTION: the install's gateway intermediate, read from the two files cert-manager keeps, as a signing authority. The files are read again when either changes, so a renewed intermediate is used without a restart. A leaf is for one DNS name, for server authentication only, never a CA, with a key of its own, and it never outlives the intermediate. The chain it returns is the leaf followed by the intermediate, which a client that trusts only the root needs. With no paths, or files that cannot be read yet, it signs nothing.
export function createFileSigningAuthority(deps: {
  certPath: string;
  keyPath: string;
  now?: () => number;
}): SigningAuthority {
  const now = deps.now ?? Date.now;
  let loaded: Loaded | null = null;

  async function load(): Promise<Loaded | null> {
    if (!deps.certPath || !deps.keyPath) return null;
    const stats = await Promise.all([
      stat(deps.certPath).catch(() => null),
      stat(deps.keyPath).catch(() => null),
    ]);
    if (stats[0] === null || stats[1] === null) return null;
    const stamp = `${stats[0].mtimeMs}:${stats[1].mtimeMs}`;
    if (loaded?.stamp === stamp) return loaded;
    const [chainPem, keyPem] = await Promise.all([
      readFile(deps.certPath, "utf8"),
      readFile(deps.keyPath, "utf8"),
    ]);
    const first = FIRST_PEM_BLOCK.exec(chainPem)?.[0];
    if (first === undefined)
      throw new Error("gateway intermediate: no certificate in the file");
    const algorithms = keyAlgorithms(keyPem);
    loaded = {
      stamp,
      certificate: new x509.X509Certificate(first),
      chainPem: chainPem.endsWith("\n") ? chainPem : `${chainPem}\n`,
      key: await subtle.importKey(
        "pkcs8",
        algorithms.der,
        algorithms.imported,
        false,
        ["sign"],
      ),
      signing: algorithms.signing,
    };
    return loaded;
  }

  return {
    async sign(hostName): Promise<IssuedCertificate | null> {
      const authority = await load();
      if (authority === null) return null;
      const keys = await subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
      );
      const serial = randomBytes(16);
      serial[0] = (serial[0]! & 0x7f) | 0x01;
      const notAfter = new Date(
        Math.min(
          now() + LEAF_LIFETIME_MS,
          authority.certificate.notAfter.getTime(),
        ),
      );
      const leaf = await x509.X509CertificateGenerator.create(
        {
          serialNumber: serial.toString("hex"),
          subject: `CN=${hostName.slice(0, 64)}`,
          issuer: authority.certificate.subject,
          notBefore: new Date(now() - CLOCK_SKEW_MS),
          notAfter,
          signingAlgorithm: authority.signing,
          publicKey: keys.publicKey,
          signingKey: authority.key,
          extensions: [
            new x509.BasicConstraintsExtension(false, undefined, true),
            new x509.KeyUsagesExtension(
              x509.KeyUsageFlags.digitalSignature,
              true,
            ),
            new x509.ExtendedKeyUsageExtension([SERVER_AUTH]),
            new x509.SubjectAlternativeNameExtension([
              { type: "dns", value: hostName },
            ]),
            ...authorityKeyIdentifier(authority.certificate),
          ],
        },
        crypto,
      );
      return {
        chainPem: `${leaf.toString("pem")}\n${authority.chainPem}`,
        keyPem: pem(
          "PRIVATE KEY",
          await subtle.exportKey("pkcs8", keys.privateKey),
        ),
        notAfter,
      };
    },
  };
}
