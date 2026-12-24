import { pipeline, Readable } from "node:stream";

import type { TransferBudget } from "../../../core/transfer-budget.js";
import type { ArtifactStore } from "../domain/artifact-store.js";

function paced(
  stream: ReadableStream<Uint8Array>,
  budget: Pick<TransferBudget, "pace">,
): ReadableStream<Uint8Array> {
  const source = Readable.fromWeb(
    stream as Parameters<typeof Readable.fromWeb>[0],
  );
  return Readable.toWeb(
    pipeline(source, budget.pace(), () => {}),
  ) as ReadableStream<Uint8Array>;
}

// UNIT_BOUNDARY_DESCRIPTION: a store whose streamed objects move at the pace of the transfer budget, whichever route carries them, so a large artifact read or stored through the api-server slows other transfers and never the sessions.
export function withPacedStreams(
  store: ArtifactStore,
  budget: Pick<TransferBudget, "pace">,
): ArtifactStore {
  return {
    ...store,
    putStream: (input) =>
      store.putStream({ ...input, body: paced(input.body, budget) }),
    async getStream(key) {
      const found = await store.getStream(key);
      return found && { ...found, stream: paced(found.stream, budget) };
    },
  };
}
