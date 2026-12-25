/// <reference types="vite/client" />
import type { Appearance } from "./appearance";
import { keep, recall } from "./kept";
import { type Piece, pieces, type Run, sampleRun, shapeOf } from "./pieces";
import type { RunReply } from "./sampler";
import type { Sheet } from "./sdf";

/**
 * Builds the avatar's meshes off the main thread; keeps recent pieces so the creator's changes rebuild little. Helpers
 * sample the fields on the other cores while this worker paints, weighs and thins the pieces whose samples are in.
 */
export interface BuildRequest {
  readonly look: Appearance;
}

export type BuildReply = { readonly pieces: readonly Piece[] } | { readonly error: string };

/** More would finish the character sooner but hold up the page, which loads and compiles on the same cores meanwhile. */
const MOST_HELPERS = 4;
/** Cores left to the page, its drawing and this worker: helpers on all of a small machine's cores freeze the page. */
const CORES_LEFT = 4;

const cache = new Map<string, unknown>();
const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<BuildRequest>) => Promise<void>) | null;
  postMessage(message: BuildReply): void;
};

/** Hands runs out in the order asked, one to each idle helper. Once a helper has failed, this worker samples by itself. */
function helpers(count: number): (run: Run) => Promise<Sheet> {
  type Job = PromiseWithResolvers<Sheet> & { run: Run };
  const waiting: Job[] = [];
  const idle: ((job: Job) => void)[] = [];
  let broken = false;
  const here = (job: Job) => job.resolve(new Promise((made) => made(sampleRun(job.run, cache))));
  for (let i = 0; i < count; i++) {
    const helper = new Worker(new URL("./sampler.ts", import.meta.url), { type: "module" });
    let doing: Job | undefined;
    const take = (job: Job) => {
      doing = job;
      helper.postMessage(job.run);
    };
    helper.onmessage = ({ data }: MessageEvent<RunReply>) => {
      if ("error" in data) doing?.reject(new Error(data.error));
      else doing?.resolve(data.sheet);
      doing = undefined;
      const job = waiting.shift();
      if (job === undefined) idle.push(take);
      else take(job);
    };
    helper.onerror = (event) => {
      // Else the page hears of it too, and gives up on this worker.
      event.preventDefault();
      broken = true;
      const left = [...(doing === undefined ? [] : [doing]), ...waiting.splice(0)];
      doing = undefined;
      left.forEach(here);
    };
    idle.push(take);
  }
  return (run) => {
    const job: Job = { ...Promise.withResolvers<Sheet>(), run };
    const take = broken ? here : idle.pop();
    if (take === undefined) waiting.push(job);
    else take(job);
    return job.promise;
  };
}

const spare = Math.min(MOST_HELPERS, navigator.hardwareConcurrency - CORES_LEFT);
// Safari before 15.5 starts no worker from a worker: there, as with no core to spare, this one samples by itself.
const sampled = typeof Worker === "undefined" || spare < 1 ? undefined : helpers(spare);

/**
 * The first look of a visit, from the last one's store if it was the same. The key holds this script's address, which
 * the build names after its content, so meshes made by other code are never found; the dev server's address does not
 * change, so it keeps none.
 */
async function first(look: Appearance): Promise<readonly Piece[]> {
  const key = `${import.meta.url}?${shapeOf(look)}`;
  const kept = import.meta.env.PROD ? await recall(key) : undefined;
  const making = pieces(look, cache, sampled);
  if (kept === undefined) {
    const made = await making;
    if (import.meta.env.PROD) void keep(key, made);
    return made;
  }
  // Made all the same, behind the character already shown: the creator's first change then rebuilds little.
  ready = making.catch(() => undefined);
  return kept;
}

let ready: Promise<unknown> | undefined;

scope.onmessage = async ({ data }) => {
  try {
    if (ready === undefined) {
      ready = Promise.resolve();
      scope.postMessage({ pieces: await first(data.look) });
      return;
    }
    await ready;
    scope.postMessage({ pieces: await pieces(data.look, cache, sampled) });
  } catch (error) {
    scope.postMessage({
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  }
};
