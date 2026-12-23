import {
  MeshStandardMaterial,
  ShaderLib,
  Texture,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from "three";
import { expect, test } from "vitest";
import { weather } from "./wear";

/** The shaders three.js would compile for the material once `weather` has changed them. */
function shaders(name: string, mask: boolean) {
  const material = new MeshStandardMaterial({ name, aoMap: mask ? new Texture() : null });
  weather(material);
  const { vertexShader, fragmentShader } = ShaderLib.standard;
  const shader = { vertexShader, fragmentShader } as WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, undefined as unknown as WebGLRenderer);
  return { ...shader, key: material.customProgramCacheKey() };
}

test("every place the wear goes into exists in this three.js: a renamed chunk would drop it without an error", () => {
  const { vertexShader, fragmentShader } = shaders("concrete", false);
  expect(vertexShader).toContain("varying vec3 vWorn;");
  expect(vertexShader).toContain("vWorn = (modelMatrix");
  expect(fragmentShader).toContain("float worn(vec3 p)");
  expect(fragmentShader).toContain("bool lies");
});

test("the copies of an instanced model wear by where each one stands, not all alike", () => {
  const { vertexShader } = shaders("concrete", false);
  const wear = vertexShader.slice(vertexShader.indexOf("#include <project_vertex>"));
  expect(wear).toMatch(
    /#ifdef USE_INSTANCING\s+\w+ = instanceMatrix \* \w+;\s+#endif\s+vWorn = \(modelMatrix/,
  );
});

test("only the ground around the slice, with its mask, is drawn from the mask, as a program of its own", () => {
  const near = shaders("context_ground_near", true);
  expect(near.fragmentShader).toContain("texture2D(aoMap, vAoMapUv)");
  expect(shaders("context_ground_near", false).fragmentShader).not.toContain(
    "aoMap, vAoMapUv).rgb",
  );
  const other = shaders("concrete", true);
  expect(other.fragmentShader).not.toContain("aoMap, vAoMapUv).rgb");
  expect(other.key).not.toBe(near.key);
});
