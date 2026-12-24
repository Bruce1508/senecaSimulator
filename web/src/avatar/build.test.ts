import { afterEach, expect, test, vi } from "vitest";
import { DEFAULT } from "./appearance";
import { workerBuilder } from "./build";

afterEach(() => vi.unstubAllGlobals());

test("once its worker has failed, a builder refuses every look at once instead of waiting for a reply", async () => {
  let worker: { onerror?: (e: { message: string }) => void } = {};
  vi.stubGlobal(
    "Worker",
    class {
      onerror?: (e: { message: string }) => void;
      constructor() {
        worker = this;
      }
      postMessage() {}
    },
  );
  const build = workerBuilder();
  const waiting = build(DEFAULT);
  worker.onerror?.({ message: "out of memory" });
  await expect(waiting).rejects.toThrow("out of memory");
  await expect(build(DEFAULT)).rejects.toThrow("out of memory");
});
