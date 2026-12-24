import {
  MeshStandardMaterial,
  ShaderLib,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from "three";
import { expect, test } from "vitest";
import { overlay } from "./paint";

test("a picture is drawn over the colour, and off its edges nothing is: its average would stripe a shirt's back", () => {
  for (const grain of [false, true]) {
    const material = new MeshStandardMaterial();
    overlay(material, grain);
    const { vertexShader, fragmentShader } = ShaderLib.standard;
    const shader = { vertexShader, fragmentShader } as WebGLProgramParametersWithUniforms;
    material.onBeforeCompile(shader, undefined as unknown as WebGLRenderer);
    const [before, after] = shader.fragmentShader.split("vec4 drawn = texture2D( map, vMapUv );");
    expect(before).toContain("#include <color_fragment>");
    expect(after).toMatch(
      /abs\( vMapUv - 0\.5 \), vec2\( 0\.5 \) \) \) \) drawn\.a = 0\.0;[\s\S]*mix\(/,
    );
  }
});
