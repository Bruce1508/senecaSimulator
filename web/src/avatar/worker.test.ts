import { afterEach, expect, test, vi } from "vitest";
import { DEFAULT } from "./appearance";
import type { BuildReply, BuildRequest } from "./worker";

afterEach(() => vi.unstubAllGlobals());

test("when its helpers do not load, the worker makes the character by itself", async () => {
  let asked = 0;
  vi.stubGlobal(
    "Worker",
    class {
      onerror?: () => void;
      postMessage() {
        asked++;
        queueMicrotask(() => this.onerror?.());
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
  expect(asked, "no helper was given work, so none failed").toBeGreaterThan(0);
  const [reply] = replies;
  expect(reply).toHaveProperty("pieces");
  expect(reply && "pieces" in reply && reply.pieces.length).toBeGreaterThan(3);
}, 60_000);
