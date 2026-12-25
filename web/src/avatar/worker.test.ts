import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULT } from "./appearance";
import { type Run, sampleRun } from "./pieces";
import type { RunReply } from "./sampler";
import type { BuildReply, BuildRequest } from "./worker";

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

/** What the worker replies when each helper answers its `n`th run (from 0) with `answer`, or fails where that is undefined. */
async function built(answer: (run: Run, n: number) => RunReply | undefined) {
  const preventDefault = vi.fn();
  vi.stubGlobal(
    "Worker",
    class {
      onmessage?: (event: { data: RunReply }) => void;
      onerror?: (event: { preventDefault(): void }) => void;
      #n = 0;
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
  return { reply: replies[0], failures: preventDefault.mock.calls.length };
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

test("a run that cannot be sampled fails the character with its reason", async () => {
  const { reply } = await built(() => ({ error: "no such field" }));
  expect(reply).toHaveProperty("error", expect.stringContaining("no such field"));
});
