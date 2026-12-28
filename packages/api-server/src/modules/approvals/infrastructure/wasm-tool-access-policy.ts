import { loadPolicy } from "@open-policy-agent/opa-wasm";
import { argumentExpressionSchema } from "api-server-api";
import { z } from "zod";
import type {
  ToolAccessDecision,
  ToolAccessPolicy,
  ToolAccessQuestion,
} from "../domain/tool-access-policy.js";

/* UNIT_BOUNDARY_DESCRIPTION: one escape of a JSON text. The group holds the code of an unpaired surrogate, which JSON.stringify writes as an escape such as `\ud800` and the policy's JSON reader refuses. */
const ESCAPE = /\\(?:u(d[89a-f]..)|.)/g;

/* UNIT_BOUNDARY_DESCRIPTION: the JSON of a question, with every unpaired surrogate written as a NUL and its code. A stored name never holds a NUL, so a name rewritten this way still equals none of them, and a method keeps its prefix. */
function jsonOf(question: ToolAccessQuestion): ArrayBuffer {
  const json = JSON.stringify(question).replace(ESCAPE, (escape, surrogate) =>
    surrogate ? `\\u0000${surrogate}` : escape,
  );
  return new TextEncoder().encode(json).buffer;
}

const by = z.array(argumentExpressionSchema).optional();

const spelled = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("arguments") }),
    z.object({ kind: z.literal("twice"), names: z.array(z.string()) }),
  ])
  .optional();

/* UNIT_BOUNDARY_DESCRIPTION: the check that an answer of the compiled policy is a decision, since the compiler cannot see what the policy returns. It accepts nothing `ToolAccessDecision` does not allow, which the compiler holds. */
const toolAccessDecision = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("pass"), connections: z.array(z.string()) }),
  z.object({ outcome: z.literal("read-body") }),
  z.object({
    outcome: z.literal("hold"),
    connection: z.string(),
    host: z.string(),
    call: z.number().int().nonnegative(),
    by,
  }),
  z.object({
    outcome: z.literal("refuse"),
    refusal: z.enum([
      "server-name-missing",
      "method",
      "body-not-sent",
      "body-missing",
      "body-unreadable",
      "channel-method",
      "channel-call",
      "blocked",
      "unnamed",
      "ask-batch",
    ]),
    connection: z.string(),
    host: z.string(),
    refused: z.array(z.number().int().nonnegative()),
    by,
    spelled,
  }),
]) satisfies z.ZodType<ToolAccessDecision>;

// UNIT_BOUNDARY_DESCRIPTION: the tool-access policy compiled to WebAssembly once and then run in this process, on one instance. An answer that is not a decision rejects, and so does a failure of the policy. An instance that failed often enough answers nothing more, so a fresh one takes its place after each failure, and a question asked meanwhile waits for it.
export async function loadWasmToolAccessPolicy(
  wasm: BufferSource,
): Promise<ToolAccessPolicy> {
  const module = await WebAssembly.compile(wasm);
  let policy = await loadPolicy(module);
  let reload: Promise<void> | undefined;
  return {
    async decide(question) {
      while (reload) await reload;
      let answer;
      try {
        [answer] = policy.evaluate(jsonOf(question));
      } catch (error) {
        reload = loadPolicy(module)
          .then((fresh) => {
            policy = fresh;
          })
          .finally(() => {
            reload = undefined;
          });
        await reload;
        throw error;
      }
      const decision = toolAccessDecision.safeParse(answer?.result);
      if (!decision.success)
        throw new Error("the tool-access policy gave no decision");
      return decision.data;
    },
  };
}
