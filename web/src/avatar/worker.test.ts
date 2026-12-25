import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULT } from "./appearance";
import { type Run, sampleRun } from "./pieces";
import type { RunReply } from "./sampler";
import type { BuildReply, BuildRequest } from "./worker";

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

/** What the worker replies when each helper answers its `n`th run (from 0) with `answer`, or fails where that is undefined. */
async function built(answer: (run: Run, n: number) => RunReply | undefined, cores = 8) {
  const preventDefault = vi.fn();
  let helpers = 0;
  vi.stubGlobal("navigator", { hardwareConcurrency: cores });
  vi.stubGlobal(
    "Worker",
    class {
      onmessage?: (event: { data: RunReply }) => void;
      onerror?: (event: { preventDefault(): void }) => void;
      #n = 0;
      constructor() {
        helpers++;
      }
      postMessage(run: Run) {
        const data = answer(run, this.#n++);
        queueMicrotask(() =>
          data === undefined ? this.onerror?.({ preventDefault }) : this.onmessage?.({ data }),
        );
      }
    },
  );
  const replies: BuildReply[] = [];
  vi.stubGlobal("postMessage", (reply: BuildReply) => replies.push(reply));
  vi.stubGlobal("onmessage", undefined);
  await import("./worker");
  const { onmessage } = globalThis as unknown as {
    onmessage: (event: { data: BuildRequest }) => Promise<void>;
  };
  await onmessage({ data: { look: DEFAULT } });
  return { reply: replies[0], failures: preventDefault.mock.calls.length, helpers };
}

test.each([
  ["do not load", 0],
  ["fail at their second run", 1],
])(
  "when its helpers %s, the worker makes the character by itself and keeps the failure from the page",
  async (_, good) => {
    const cache = new Map<string, unknown>();
    const { reply, failures } = await built((run, n) =>
      n < good ? { sheet: sampleRun(run, cache) } : undefined,
    );
    expect(failures, "no helper failed, or the page heard of it").toBeGreaterThan(0);
    expect(reply).toHaveProperty("pieces");
    expect(reply && "pieces" in reply && reply.pieces.length).toBeGreaterThan(3);
  },
  60_000,
);

test("on four cores the worker makes the character by itself: helpers there freeze the page", async () => {
  const { reply, helpers } = await built(() => undefined, 4);
  expect(helpers).toBe(0);
  expect(reply).toHaveProperty("pieces");
}, 60_000);

test("a run that cannot be sampled fails the character with its reason", async () => {
  const { reply } = await built(() => ({ error: "no such field" }));
  expect(reply).toHaveProperty("error", expect.stringContaining("no such field"));
});
