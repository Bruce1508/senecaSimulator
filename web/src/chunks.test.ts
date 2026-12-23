import { ShaderChunk } from "three";
import { expect, test } from "vitest";
import { joinSunShadows, once } from "./chunks";

test("a patch replaces text that is there exactly once, and names the text it misses", () => {
  expect(once("a b c", "b", "$&x")).toBe("a $&x c");
  expect(() => once("a c", "b", "x")).toThrow(/three's shader no longer has.*b/);
  expect(() => once("b b", "b", "x")).toThrow(/three's shader/);
});

test("the two sun maps are joined in three's own light loop, and the second light adds nothing", () => {
  joinSunShadows();
  expect(ShaderChunk.shadowmap_pars_fragment).toContain("float sunShadow()");
  expect(ShaderChunk.lights_fragment_begin).toMatch(/receiveShadow \) \? sunShadow\(\) : 1\.0/);
  expect(ShaderChunk.lights_fragment_begin).toMatch(/#if UNROLLED_LOOP_INDEX == 0\s+RE_Direct\(/);
});
