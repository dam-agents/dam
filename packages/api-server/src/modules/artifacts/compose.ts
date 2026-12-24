import { S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";
import type { TransferBudget } from "../../core/transfer-budget.js";
import type { ArtifactStore } from "./domain/artifact-store.js";

import {
  createS3ArtifactStore,
  ensureBucket,
} from "./infrastructure/s3-artifact-store.js";
import { withPacedStreams } from "./infrastructure/paced-artifact-store.js";
import { createUnconfiguredArtifactStore } from "./infrastructure/unconfigured-artifact-store.js";
import { withUnreachableAsUnavailable } from "./infrastructure/unreachable-artifact-store.js";
import type { ArtifactService } from "./services/artifact-service.js";
import { createArtifactService } from "./services/artifact-service.js";

export interface ObjectStorageConfig {
  endpoint: string;
  agentEndpoint: string;
  publicEndpoint: string | null;
  region: string;
  bucket: string;
  forcePathStyle: boolean;
  credentials: { accessKeyId: string; secretAccessKey: string } | null;
}

export interface ComposeArtifactsDeps {
  maxBytes: number;
  objectStorage: ObjectStorageConfig | null;
  budget: Pick<TransferBudget, "pace">;
}

export function composeArtifactsModule(deps: ComposeArtifactsDeps): {
  service: ArtifactService;
  ensureReady: () => Promise<void>;
  store: ArtifactStore | null;
} {
  if (!deps.objectStorage) {
    const service = createArtifactService({
      store: createUnconfiguredArtifactStore(),
      maxBytes: deps.maxBytes,
    });
    return {
      service,
      ensureReady: () => Promise.resolve(),
      store: null,
    };
  }

  const { endpoint, agentEndpoint, publicEndpoint, ...common } =
    deps.objectStorage;
  const clientConfig = (ep: string): S3ClientConfig => ({
    endpoint: ep,
    region: common.region,
    forcePathStyle: common.forcePathStyle,
    requestChecksumCalculation: "WHEN_REQUIRED",
    ...(common.credentials ? { credentials: common.credentials } : {}),
  });
  const client = new S3Client(clientConfig(endpoint));
  const store = withPacedStreams(
    withUnreachableAsUnavailable(
      createS3ArtifactStore({
        client,
        bucket: common.bucket,
        agentSigner:
          agentEndpoint === endpoint
            ? client
            : new S3Client(clientConfig(agentEndpoint)),
        browserSigner: publicEndpoint
          ? publicEndpoint === endpoint
            ? client
            : new S3Client(clientConfig(publicEndpoint))
          : null,
      }),
    ),
    deps.budget,
  );
  const service = createArtifactService({ store, maxBytes: deps.maxBytes });
  return {
    service,
    ensureReady: () => ensureBucket(client, common.bucket),
    store,
  };
}
