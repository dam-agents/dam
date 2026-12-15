export interface OpaClient {
  putData(path: string, document: unknown): Promise<void>;
  evaluate(path: string, input: unknown): Promise<unknown>;
}

const DEFAULT_TIMEOUT_MS = 2_000;

/* UNIT_BOUNDARY_DESCRIPTION: the REST API of one OPA server: `putData` replaces the document at a data path, and `evaluate` answers the value of a rule for an input, undefined when the rule has none (as when the data is missing). Either throws when the server cannot be reached, does not answer within the timeout, or answers with an error status, so a caller cannot read a failure as an answer. */
export function createOpaClient(opts: {
  url: string;
  timeoutMs?: number;
}): OpaClient {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const urlOf = (path: string) =>
    new URL(`/v1/data/${path}`, opts.url).toString();
  async function send(
    method: "PUT" | "POST",
    path: string,
    body: unknown,
  ): Promise<Response> {
    const response = await fetch(urlOf(path), {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const text = (await response.text()).slice(0, 200);
      throw new Error(
        `OPA answered ${method} ${path} with ${response.status}: ${text}`,
      );
    }
    return response;
  }
  return {
    async putData(path, document) {
      await (await send("PUT", path, document)).arrayBuffer();
    },
    async evaluate(path, input) {
      const answer: unknown = await (
        await send("POST", path, { input })
      ).json();
      return typeof answer === "object" && answer !== null
        ? (answer as { result?: unknown }).result
        : undefined;
    },
  };
}
