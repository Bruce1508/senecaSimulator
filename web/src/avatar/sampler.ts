import { type Run, sampleRun } from "./pieces";
import type { Sheet } from "./sdf";

/** One of the avatar worker's helpers (`worker.ts`): samples the runs it is sent, one at a time. */
export type RunReply = { readonly sheet: Sheet } | { readonly error: string };

const cache = new Map<string, unknown>();
const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<Run>) => void) | null;
  postMessage(message: RunReply, transfer?: Transferable[]): void;
};

scope.onmessage = ({ data }) => {
  try {
    const sheet = sampleRun(data, cache);
    const { inside, cells, positions, normals } = sheet;
    scope.postMessage(
      { sheet },
      [inside, cells, positions, normals].map((a) => a.buffer as ArrayBuffer),
    );
  } catch (error) {
    scope.postMessage({
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  }
};
