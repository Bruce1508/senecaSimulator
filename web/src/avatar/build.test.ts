import { afterEach, expect, test, vi } from "vitest";
import { type Appearance, DEFAULT } from "./appearance";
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

test("only the latest look is made after the one in hand: a queue would keep a visitor who clicks along a row waiting for each", async () => {
  const asked: Appearance[] = [];
  let reply: (data: unknown) => void = () => {};
  vi.stubGlobal(
    "Worker",
    class {
      onmessage?: (e: { data: unknown }) => void;
      constructor() {
        reply = (data) => this.onmessage?.({ data });
      }
      postMessage(request: { look: Appearance }) {
        asked.push(request.look);
      }
    },
  );
  const build = workerBuilder();
  const looks = (["hoodie", "tee", "sweater", "varsity"] as const).map((top) => ({
    ...DEFAULT,
    top,
  }));
  const made = looks.map((look) => build(look));
  expect(asked).toEqual([looks[0]]);
  reply({ error: "no hoodie today" });
  await expect(made[0]).rejects.toThrow("no hoodie today");
  expect(asked, "looks nobody waits for were made").toEqual([looks[0], looks[3]]);
  const pieces: never[] = [];
  reply({ pieces });
  for (const m of made.slice(1)) expect(await m).toBe(pieces);
  void build(DEFAULT);
  expect(asked).toHaveLength(3);
});
