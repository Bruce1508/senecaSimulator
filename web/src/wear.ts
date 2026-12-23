import type { MeshStandardMaterial, WebGLProgramParametersWithUniforms } from "three";

const NOISE = /* glsl */ `
varying vec3 vWorn;
float wornAt(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float worn(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  vec2 o = vec2(0.0, 1.0);
  return mix(
    mix(mix(wornAt(i), wornAt(i + o.yxx), f.x), mix(wornAt(i + o.xyx), wornAt(i + o.yyx), f.x), f.y),
    mix(mix(wornAt(i + o.xxy), wornAt(i + o.yxy), f.x), mix(wornAt(i + o.xyy), wornAt(i + o.yyy), f.x), f.y),
    f.z);
}
`;

/**
 * The ground near the viewer around the slice, whose photo has 0.4 m pixels: the mask baked beside it (context.py's
 * surfaces: red asphalt, green paving, blue photo only) is cut sharp at one half and filled with the slice's materials.
 */
const SHARP = /* glsl */ `
        vec3 kind = texture2D(aoMap, vAoMapUv).rgb + 0.10 * (worn(vWorn * 4.0) - 0.5);
        float fine = worn(vWorn * 9.0) + 0.6 * worn(vWorn * 31.0) - 0.8;
        vec3 turf = vec3(0.062, 0.105, 0.026) * (1.0 + 0.9 * fine + 0.5 * (worn(vWorn * 1.7) - 0.5));
        vec3 paving = vec3(0.42, 0.38, 0.31) * (1.0 + 0.16 * fine);
        vec3 tar = vec3(0.105, 0.105, 0.108) * (1.0 + 0.34 * fine);
        vec3 sharp = mix(mix(turf, paving, smoothstep(0.46, 0.54, kind.g)), tar, smoothstep(0.46, 0.54, kind.r));
        float close = (1.0 - smoothstep(35.0, 95.0, length(vViewPosition))) * (1.0 - smoothstep(0.3, 0.6, kind.b));
        diffuseColor.rgb *= 1.0 + 0.3 * smoothstep(0.3, 0.6, kind.b) * fine;
        diffuseColor.rgb = mix(diffuseColor.rgb, sharp, close);`;

/** Loose ground: stone and soil trodden into each other in broad patches, and pairs of ruts where the machines and carts went. */
const LOOSE = /* glsl */ `
        float mixed = worn(vWorn * vec3(0.09, 0.0, 0.09)) * 0.65 + worn(vWorn * vec3(0.37, 0.0, 0.37)) * 0.35;
        float bend = 5.0 * worn(vWorn * vec3(0.045, 0.0, 0.045));
        float rut = worn(vec3(vWorn.x * 0.06, 0.0, (vWorn.z + bend) * 1.15)) * smoothstep(0.35, 0.65, worn(vWorn.zyx * vec3(0.05, 0.0, 0.05) + 7.0));
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.66, 0.56, 0.44), 0.85 * smoothstep(0.42, 0.68, mixed));
        diffuseColor.rgb *= 1.0 - 0.17 * smoothstep(0.38, 0.7, rut) + 0.10 * worn(vWorn * 2.6);`;

/**
 * Uneven wear over a material, fixed in the world: broad light and dark patches on what lies flat, which break up its
 * repeating texture, and streaks down what stands. No texture and no draw call.
 */
export function weather(material: MeshStandardMaterial): void {
  const masked = material.name === "context_ground_near" && material.aoMap !== null;
  const surface = masked ? SHARP : material.name === "gravel" ? LOOSE : "";
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWorn;")
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
        vec4 wornAtVertex = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
        wornAtVertex = instanceMatrix * wornAtVertex;
        #endif
        vWorn = (modelMatrix * wornAtVertex).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${NOISE}`)
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>${surface}
        bool lies = abs((vec4(normal, 0.0) * viewMatrix).y) > 0.6;
        diffuseColor.rgb *= 1.0
          + (lies ? 0.26 : 0.16) * (worn(vWorn * (lies ? 0.13 : 0.31)) - 0.5)
          + (lies ? 0.14 : 0.12) * (worn(vWorn * (lies ? vec3(0.9) : vec3(2.3, 0.35, 2.3))) - 0.5);`,
      );
  };
  material.customProgramCacheKey = () => `weathered:${surface}`;
}
