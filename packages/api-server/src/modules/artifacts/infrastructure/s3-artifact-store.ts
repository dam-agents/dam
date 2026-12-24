import {
  BucketAlreadyOwnedByYou,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import type {
  Artifact,
  ArtifactStat,
  ArtifactStore,
} from "../domain/artifact-store.js";
import { contentDisposition } from "../../../core/content-disposition.js";
import { putToLink } from "./put-to-link.js";

const STREAMED_PUT_LINK_SECONDS = 60;

export function createS3ArtifactStore(deps: {
  client: S3Client;
  bucket: string;
  agentSigner: S3Client;
  browserSigner: S3Client | null;
}): ArtifactStore {
  async function head(key: string): Promise<ArtifactStat | null> {
    try {
      const res = await deps.client.send(
        new HeadObjectCommand({ Bucket: deps.bucket, Key: key }),
      );
      return {
        contentType: res.ContentType ?? "application/octet-stream",
        sizeBytes: res.ContentLength ?? 0,
      };
    } catch (err) {
      if (err instanceof NoSuchKey || err instanceof NotFound) return null;
      throw err;
    }
  }

  async function getObject(key: string) {
    try {
      return await deps.client.send(
        new GetObjectCommand({ Bucket: deps.bucket, Key: key }),
      );
    } catch (err) {
      if (err instanceof NoSuchKey || err instanceof NotFound) return null;
      throw err;
    }
  }

  return {
    async put(input) {
      await deps.client.send(
        new PutObjectCommand({
          Bucket: deps.bucket,
          Key: input.key,
          Body: input.content,
          ContentType: input.contentType,
        }),
      );
    },

    async putStream({ key, ...input }) {
      const link = await getSignedUrl(
        deps.client,
        new PutObjectCommand({ Bucket: deps.bucket, Key: key }),
        { expiresIn: STREAMED_PUT_LINK_SECONDS },
      );
      await putToLink(link, input);
    },

    async get(key): Promise<Artifact | null> {
      const res = await getObject(key);
      const bytes = await res?.Body?.transformToByteArray();
      if (!res || !bytes) return null;
      const content = Buffer.from(bytes);
      return {
        key,
        content,
        contentType: res.ContentType ?? "application/octet-stream",
        sizeBytes: content.byteLength,
        createdAt: res.LastModified ?? new Date(),
      };
    },

    async getStream(key) {
      const res = await getObject(key);
      if (!res?.Body) return null;
      return {
        stream: res.Body.transformToWebStream(),
        contentType: res.ContentType ?? "application/octet-stream",
        sizeBytes: res.ContentLength ?? 0,
      };
    },

    async getRange(key, start, end): Promise<Buffer | null> {
      try {
        const res = await deps.client.send(
          new GetObjectCommand({
            Bucket: deps.bucket,
            Key: key,
            Range: `bytes=${start}-${end}`,
          }),
        );
        const bytes = await res.Body?.transformToByteArray();
        return bytes ? Buffer.from(bytes) : null;
      } catch (err) {
        if (err instanceof NoSuchKey || err instanceof NotFound) return null;
        throw err;
      }
    },

    async exists(key): Promise<boolean> {
      return (await head(key)) !== null;
    },

    head,

    async delete(key): Promise<void> {
      await deps.client.send(
        new DeleteObjectCommand({ Bucket: deps.bucket, Key: key }),
      );
    },

    presignUpload(key, opts): Promise<string | null> {
      return getSignedUrl(
        deps.agentSigner,
        new PutObjectCommand({ Bucket: deps.bucket, Key: key }),
        { expiresIn: opts.expiresSeconds },
      );
    },

    async presignDownload(key, opts): Promise<string | null> {
      const signer =
        opts.audience === "agent" ? deps.agentSigner : deps.browserSigner;
      if (!signer) return null;
      return getSignedUrl(
        signer,
        new GetObjectCommand({
          Bucket: deps.bucket,
          Key: key,
          ResponseContentDisposition: contentDisposition(opts.filename),
        }),
        { expiresIn: opts.expiresSeconds },
      );
    },
  };
}

export async function ensureBucket(
  client: S3Client,
  bucket: string,
): Promise<void> {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
    return;
  } catch (err) {
    if (!(err instanceof NotFound)) throw err;
  }
  try {
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  } catch (err) {
    if (err instanceof BucketAlreadyOwnedByYou) return;
    throw err;
  }
}
