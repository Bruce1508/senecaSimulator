import { Color, ShaderChunk } from "three";
import { expect, test } from "vitest";
import { hazeTowardsHorizon, joinSunShadows, once } from "./chunks";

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

test("the avatar's own map darkens the sun's light only where there is a third map and only inside its box", () => {
  const { shadowmap_pars_fragment: glsl } = ShaderChunk;
  expect(glsl).toMatch(/#if NUM_DIR_LIGHT_SHADOWS == 3\s+float inAvatar = withinBox\(/);
  expect(glsl).toMatch(/lit = min\(lit, mix\(1\.0, getShadow\(directionalShadowMap\[ 2 \]/);
});

test("fog is mixed by distance in linear light before tone mapping, and three's own fog is gone", () => {
  const [towards, away] = [new Color(1, 0.5, 0.25), new Color(0.25, 0.5, 1)];
  hazeTowardsHorizon(towards, away);
  expect(ShaderChunk.opaque_fragment).toContain(
    "mix(vec3(0.25000, 0.50000, 1.00000), vec3(1.00000, 0.50000, 0.25000), sunSide * sunSide)",
  );
  expect(ShaderChunk.opaque_fragment).toContain("smoothstep(fogNear, fogFar, length(vFogRay))");
  expect(ShaderChunk.fog_fragment).toBe("");
  expect(ShaderChunk.fog_vertex).toContain("vFogRay");
  expect(() => hazeTowardsHorizon(towards, away)).toThrow(/three's shader/);
});
