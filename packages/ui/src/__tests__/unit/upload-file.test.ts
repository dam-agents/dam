// TEST_OVERVIEW: A file attached in chat or uploaded from the Files panel goes to the Agent as the request body itself, never as base64, so its size is bounded by the upload limit and the Agent's free disk. Both of those refuse the file before any byte is sent, with the limit in the message. An Agent whose runtime predates the raw route still takes a file of up to 50 MB the old way, and a larger one gets a message that says to restart the Agent.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../auth.js", () => ({
  authFetch: (input: string, init?: RequestInit) => fetch(input, init),
}));

const { uploadFile, UploadConflictError, MAX_UPLOAD_BYTES } =
  await import("../../modules/files/api/upload-file.js");

interface Sent {
  url: string;
  method: string | undefined;
  body: unknown;
}

function fileOf(name: string, size: number, type = "video/mp4"): File {
  const file = new File(["data"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

function client(free: number | null = null) {
  const relayed: unknown[] = [];
  return {
    relayed,
    freeBytes: async () => free,
    relayUpload: async (input: unknown) => {
      relayed.push(input);
      return { mtimeMs: 2, absolutePath: "/home/agent/relayed" };
    },
  };
}

function answer(status: number, body = "") {
  const sent: Sent[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    sent.push({ url, method: init?.method, body: init?.body });
    return new Response(body || null, {
      status,
      headers: body ? { "content-type": "application/json" } : {},
    });
  });
  return sent;
}

afterEach(() => vi.unstubAllGlobals());

const message = (p: Promise<unknown>) =>
  p.then(
    () => "",
    (e: Error) => e.message,
  );

describe("raw file upload from the browser", () => {
  // TEST_SCENARIO: a 300 MB recording, over the old 50 MB cap, is sent as the File itself in a PUT to the Agent's upload route, with its path in the query, and the relay is not used.
  it("sends the File as the body of a PUT", async () => {
    const sent = answer(
      200,
      '{"mtimeMs":1,"absolutePath":"/home/agent/.uploads/s/a-talk.mp4"}',
    );
    const file = fileOf("talk.mp4", 300 * 1024 * 1024);
    const c = client();
    const res = await uploadFile(
      "a1",
      { path: ".uploads/s/a-talk.mp4", file, overwrite: true },
      c,
    );
    expect(res.absolutePath).toBe("/home/agent/.uploads/s/a-talk.mp4");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe("PUT");
    expect(sent[0]!.url).toBe(
      "/api/agents/a1/files/upload?path=.uploads%2Fs%2Fa-talk.mp4&overwrite=1",
    );
    expect(sent[0]!.body).toBe(file);
    expect(c.relayed).toEqual([]);
  });

  // TEST_SCENARIO: a file over the upload limit is refused with the limit in the message, and nothing is sent.
  it("refuses a file over the limit before sending", async () => {
    const sent = answer(200);
    const text = await message(
      uploadFile(
        "a1",
        {
          path: "huge.mov",
          file: fileOf("huge.mov", MAX_UPLOAD_BYTES + 1024 ** 3),
          overwrite: false,
        },
        client(),
      ),
    );
    expect(text).toContain("huge.mov is 6 GiB, over the 5 GiB upload limit");
    expect(sent).toEqual([]);
  });

  // TEST_SCENARIO: a file larger than the Agent's free disk is refused before sending, with both sizes in the message, so a person does not wait for an upload that cannot fit.
  it("refuses a file larger than the agent's free disk before sending", async () => {
    const sent = answer(200);
    const text = await message(
      uploadFile(
        "a1",
        {
          path: "talk.mp4",
          file: fileOf("talk.mp4", 2 * 1024 * 1024),
          overwrite: false,
        },
        client(1024 * 1024),
      ),
    );
    expect(text).toContain("of disk free");
    expect(sent).toEqual([]);
  });

  // TEST_SCENARIO: a file already at the path comes back as a conflict the Files panel can ask about, not as a failed upload.
  it("reports a file already there as a conflict", async () => {
    answer(409, '{"error":"path already exists"}');
    await expect(
      uploadFile(
        "a1",
        { path: "a.txt", file: fileOf("a.txt", 3), overwrite: false },
        client(),
      ),
    ).rejects.toBeInstanceOf(UploadConflictError);
  });

  // TEST_SCENARIO: the runtime's own refusal reaches the person in its words.
  it("shows the server's error", async () => {
    answer(507, '{"error":"the agent\'s disk is full"}');
    expect(
      await message(
        uploadFile(
          "a1",
          { path: "a.bin", file: fileOf("a.bin", 3), overwrite: false },
          client(),
        ),
      ),
    ).toBe("the agent's disk is full");
  });

  // TEST_SCENARIO: an Agent whose runtime has no raw route answers 404 with no body; a file that fits the old 50 MB relay message goes the old way, as base64.
  it("falls back to the relay on an older runtime for a small file", async () => {
    answer(404);
    const c = client();
    const res = await uploadFile(
      "a1",
      {
        path: "a.txt",
        file: fileOf("a.txt", 4, "text/plain"),
        overwrite: false,
      },
      c,
    );
    expect(res.absolutePath).toBe("/home/agent/relayed");
    expect(c.relayed).toEqual([
      {
        path: "a.txt",
        contentBase64: btoa("data"),
        contentType: "text/plain",
        overwrite: false,
      },
    ]);
  });

  // TEST_SCENARIO: on an older runtime a file over 50 MB cannot go the old way, and the message says to restart the Agent instead of failing with an unclear error.
  it("asks for a restart on an older runtime for a large file", async () => {
    answer(404);
    const c = client();
    const text = await message(
      uploadFile(
        "a1",
        {
          path: "talk.mp4",
          file: fileOf("talk.mp4", 60 * 1024 * 1024),
          overwrite: false,
        },
        c,
      ),
    );
    expect(text).toContain("Restart it");
    expect(c.relayed).toEqual([]);
  });
});
