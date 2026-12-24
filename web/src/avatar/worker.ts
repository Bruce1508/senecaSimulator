import type { Appearance } from "./appearance";
import { type Piece, pieces } from "./pieces";

/** Builds the avatar's meshes off the main thread; keeps recent pieces so the creator's changes rebuild little. */
export interface BuildRequest {
  readonly id: number;
  readonly look: Appearance;
}

export type BuildReply =
  | { readonly id: number; readonly pieces: readonly Piece[] }
  | { readonly id: number; readonly error: string };

const cache = new Map<string, unknown>();
const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<BuildRequest>) => Promise<void>) | null;
  postMessage(message: BuildReply): void;
};

scope.onmessage = async ({ data }) => {
  try {
    scope.postMessage({ id: data.id, pieces: await pieces(data.look, cache) });
  } catch (error) {
    scope.postMessage({
      id: data.id,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  }
};
