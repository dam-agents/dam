import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import type { LookupFunction } from "node:net";
import {
  HeadBucketCommand,
  ListBucketsCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type {
  S3CredentialProbe,
  S3CredentialProbeOutcome,
} from "../domain/s3-credential-probe.js";
import {
  RefusedTarget,
  connectLookup,
  refusedTargetReason,
} from "./refused-target.js";

const DEFAULT_TIMEOUT_MS = 10_000;

const REFUSAL_NAMES = new Set([
  "InvalidAccessKeyId",
  "SignatureDoesNotMatch",
  "AccessDenied",
  "Forbidden",
  "Unauthorized",
]);

const MISSING_BUCKET_NAMES = new Set(["NoSuchBucket", "NotFound"]);

const RECOGNIZED_S3_ERROR_NAMES = new Set([
  "PermanentRedirect",
  "AuthorizationHeaderMalformed",
  "RequestTimeTooSkewed",
  "SlowDown",
  "ServiceUnavailable",
  "InternalError",
]);

const RECOGNIZED_TRANSPORT_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "EPROTO",
  "TimeoutError",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_UNTRUSTED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

interface SdkError {
  name?: string;
  message?: string;
  code?: string;
  $metadata?: { httpStatusCode?: number };
}

function classify(err: unknown): S3CredentialProbeOutcome {
  if (err instanceof RefusedTarget) {
    return { ok: false, reason: "unreachable", detail: err.message };
  }
  const e = (err ?? {}) as SdkError;
  const name = typeof e.name === "string" ? e.name : "";
  const status = e.$metadata?.httpStatusCode;
  if (name === "RequestTimeTooSkewed") {
    return {
      ok: false,
      reason: "failed",
      detail:
        status !== undefined
          ? `RequestTimeTooSkewed (HTTP ${status})`
          : "RequestTimeTooSkewed",
    };
  }
  if (REFUSAL_NAMES.has(name) || status === 401 || status === 403) {
    return {
      ok: false,
      reason: "refused",
      detail: REFUSAL_NAMES.has(name) ? name : `HTTP ${status}`,
    };
  }
  if (MISSING_BUCKET_NAMES.has(name) || status === 404) {
    return {
      ok: false,
      reason: "no-such-bucket",
      detail: MISSING_BUCKET_NAMES.has(name) ? name : "HTTP 404",
    };
  }
  if (status === undefined) {
    const code =
      typeof e.code === "string" && RECOGNIZED_TRANSPORT_CODES.has(e.code)
        ? e.code
        : RECOGNIZED_TRANSPORT_CODES.has(name)
          ? name
          : "connection failed";
    return {
      ok: false,
      reason: "unreachable",
      detail: code,
    };
  }
  return {
    ok: false,
    reason: "failed",
    detail: RECOGNIZED_S3_ERROR_NAMES.has(name)
      ? `${name} (HTTP ${status})`
      : `HTTP ${status}`,
  };
}

export function createS3CredentialProbe(
  opts: {
    timeoutMs?: number;
    refuseTarget?: typeof refusedTargetReason;
    lookup?: LookupFunction | null;
  } = {},
): S3CredentialProbe {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const refuseTarget = opts.refuseTarget ?? refusedTargetReason;
  const lookup = opts.lookup === undefined ? connectLookup : opts.lookup;
  return {
    async probe(input) {
      let target: URL;
      try {
        target = new URL(input.endpoint);
      } catch (err) {
        return classify(err);
      }
      if (target.username !== "" || target.password !== "") {
        return {
          ok: false,
          reason: "unreachable",
          detail:
            "the address carries a credential, which the platform does not send",
        };
      }
      const deadline = AbortSignal.timeout(timeoutMs);
      const refused = await refuseTarget(target.hostname, deadline);
      if (refused !== null) {
        return { ok: false, reason: "unreachable", detail: refused };
      }
      const httpAgent = new HttpAgent({
        keepAlive: false,
        ...(lookup ? { lookup } : {}),
      });
      const httpsAgent = new HttpsAgent({
        keepAlive: false,
        ...(lookup ? { lookup } : {}),
      });
      const client = new S3Client({
        defaultsMode: "standard",
        endpoint: input.endpoint,
        region: input.region,
        forcePathStyle: true,
        credentials: {
          accessKeyId: input.accessKeyId,
          secretAccessKey: input.secretAccessKey,
        },
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
        maxAttempts: 1,
        requestHandler: {
          connectionTimeout: timeoutMs,
          requestTimeout: timeoutMs,
          httpAgent,
          httpsAgent,
        },
      });
      try {
        if (input.bucket) {
          await client.send(new HeadBucketCommand({ Bucket: input.bucket }), {
            abortSignal: deadline,
          });
        } else {
          await client.send(new ListBucketsCommand({}), {
            abortSignal: deadline,
          });
        }
        return { ok: true };
      } catch (err) {
        return classify(err);
      } finally {
        client.destroy();
        httpAgent.destroy();
        httpsAgent.destroy();
      }
    },
  };
}
