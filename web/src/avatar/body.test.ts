import { expect, test } from "vitest";
import { CATEGORIES, choices, DEFAULT } from "./appearance";
import { body, proportions } from "./body";
import { outfit } from "./wardrobe";

const FRAMES = choices("frame") as ("masc" | "fem" | "even")[];
const BUILDS = choices("build");

/** A fixed scatter over the whole figure: the same points on every run. */
function scatter(n: number): [number, number, number][] {
  let seed = 7;
  const next = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  return Array.from({ length: n }, () => [
    next() * 1.7 - 0.85,
    next() * 1.85 - 0.02,
    next() * 0.6 - 0.3,
  ]);
}

test("holding each part off by its box changes no field inside or on the body: a part reaching past its box would be clipped", () => {
  expect(CATEGORIES).toContain("frame");
  for (const frame of FRAMES)
    for (const build of BUILDS) {
      const p = proportions({ ...DEFAULT, frame, build } as typeof DEFAULT);
      const fast = body(p);
      const exact = body(p, true);
      let near = 0;
      // The head's loft understates distance far from it, so only points inside or on a surface are compared.
      const check = (got: number, want: number, what: string) => {
        if (want > 0.002) return 0;
        expect(got, what).toBeCloseTo(want, 9);
        return 1;
      };
      for (const [x, y, z] of scatter(80000)) {
        const at = `${frame}/${build} at ${x},${y},${z}`;
        near += check(fast.field(x, y, z), exact.field(x, y, z), at);
        for (const [name, part] of Object.entries(exact.parts))
          check(
            fast.parts[name as keyof typeof fast.parts](x, y, z),
            part(x, y, z),
            `${name} ${at}`,
          );
      }
      expect(near).toBeGreaterThan(1000);
    }
}, 60_000);

test("keeps a neckline near the neck on the broadest shoulders", () => {
  const look = { ...DEFAULT, build: "sturdy", top: "tee", bag: "none" } as const;
  const b = body(proportions(look));
  const tee = outfit(b, look).garments.find((g) => g.layer === "top");
  for (const x of [-0.115, 0.115]) {
    let y = 1.4;
    while (b.parts.torso(x, y, -0.012) < 0.004) y += 0.0005;
    expect(tee?.field(x, y, -0.012), "the shoulder beside the neck is bare").toBeLessThan(0);
  }
});
