import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const STORE_INACTIVITY_MS = 60_000;

// UNIT_BOUNDARY_DESCRIPTION: PUTs a body of known length to a signed link of the object store as it arrives. The store keeps an object only when it got the whole length, so a body cut short leaves nothing behind.
export async function putToLink(
  link: string,
  input: {
    body: ReadableStream<Uint8Array>;
    sizeBytes: number;
    contentType: string;
  },
): Promise<void> {
  const url = new URL(link);
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  const req = send(url, {
    method: "PUT",
    headers: {
      "Content-Type": input.contentType,
      "Content-Length": input.sizeBytes,
    },
  });
  req.setTimeout(STORE_INACTIVITY_MS, () =>
    req.destroy(new Error("the object store stopped answering")),
  );
  const status = new Promise<number>((resolve, reject) => {
    req.on("error", reject);
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
  });
  const body = Readable.fromWeb(
    input.body as Parameters<typeof Readable.fromWeb>[0],
  );
  let sent = 0;
  const whole = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      sent += chunk.length;
      done(null, chunk);
    },
    flush(done) {
      done(
        sent === input.sizeBytes
          ? null
          : new Error(
              `the body ended after ${sent} of ${input.sizeBytes} bytes`,
            ),
      );
    },
  });
  const [answered] = await Promise.all([status, pipeline(body, whole, req)]);
  if (answered < 200 || answered >= 300)
    throw new Error(`the object store answered the upload with ${answered}`);
}
