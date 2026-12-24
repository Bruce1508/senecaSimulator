import { type Color, ShaderChunk, Vector2 } from "three";
import { FAR_FADE, SUN } from "./sun";

/** The one place of `text` in a shader (as in three's build, which has fewer blank lines than its sources) replaced; throws when three changed it, which would otherwise drop the patch silently. */
export function once(source: string, text: string, replacement: string): string {
  if (source.split(text).length !== 2)
    throw new Error(`three's shader no longer has this text exactly once: ${text}`);
  return source.replace(text, () => replacement);
}

const SHADOW =
  "directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;";
const LIT =
  "RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );";

const SUN_SHADOW = /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS >= 2
float withinBox(const in vec4 at, const in float fade) {
  vec2 edge = min(at.xy, 1.0 - at.xy);
  return smoothstep(0.0, fade, min(edge.x, edge.y));
}
float mapShadow(const in int i, const in vec4 at) {
  return i == 0
    ? getShadow(directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowIntensity, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, at)
    : getShadow(directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, directionalLightShadows[ 1 ].shadowIntensity, directionalLightShadows[ 1 ].shadowBias, directionalLightShadows[ 1 ].shadowRadius, at);
}
float sunShadow() {
  float inNear = withinBox(vDirectionalShadowCoord[ 0 ], 0.1);
  float inFar = withinBox(vDirectionalShadowCoord[ 1 ], ${FAR_FADE.toFixed(3)});
  float lit = 1.0;
  if (inNear < 1.0 && inFar > 0.0) lit = mix(1.0, mapShadow(1, vDirectionalShadowCoord[ 1 ]), inFar);
  if (inNear > 0.0) lit = mix(lit, mapShadow(0, vDirectionalShadowCoord[ 0 ]), inNear);
  #if NUM_DIR_LIGHT_SHADOWS == 3
  float inAvatar = withinBox(vDirectionalShadowCoord[ 2 ], 0.02);
  if (inAvatar > 0.0 && lit > 0.0) lit = min(lit, mix(1.0, getShadow(directionalShadowMap[ 2 ], directionalLightShadows[ 2 ].shadowMapSize, directionalLightShadows[ 2 ].shadowIntensity, directionalLightShadows[ 2 ].shadowBias, directionalLightShadows[ 2 ].shadowRadius, vDirectionalShadowCoord[ 2 ]), inAvatar));
  #endif
  return lit;
}
#endif
`;

/**
 * One sun with several shadow maps: directional light 0 is shaded by its own map near the view, by light 1's map beyond
 * it, and by light 2's map of the avatar alone where there is one; lights 1 and 2 only carry those maps. A scene with
 * one light keeps three's shading.
 */
export function joinSunShadows(): void {
  ShaderChunk.shadowmap_pars_fragment += SUN_SHADOW;
  ShaderChunk.lights_fragment_begin = once(
    ShaderChunk.lights_fragment_begin,
    `${SHADOW}\n\t\t#endif\n\t\t${LIT}`,
    `#if NUM_DIR_LIGHT_SHADOWS >= 2
    directLight.color *= ( directLight.visible && receiveShadow ) ? sunShadow() : 1.0;
    #else
    ${SHADOW}
    #endif
    #endif
    #if UNROLLED_LOOP_INDEX == 0
    ${LIT}
    #endif`,
  );
}

const glsl = ({ r, g, b }: Color) => `vec3(${[r, g, b].map((v) => v.toFixed(5)).join(", ")})`;

/**
 * Fog that ends in the horizon's colour: `towards` the sun or `away` from it, in the scene's linear light. three mixes
 * fog after tone mapping, where a sky colour is no longer the sky's; and by depth along the view, so fog would shift as
 * the camera turns. This mixes it before, by distance. Every material whose shader ends in `opaque_fragment` takes it,
 * which is all that three fogs but `ShadowMaterial`.
 */
export function hazeTowardsHorizon(towards: Color, away: Color): void {
  if (!ShaderChunk.fog_fragment.includes("vFogDepth"))
    throw new Error("three's shader no longer has its fog in fog_fragment");
  const { x, y } = new Vector2(SUN.direction.x, SUN.direction.z).normalize();
  ShaderChunk.fog_pars_vertex = "#ifdef USE_FOG\nvarying vec3 vFogRay;\n#endif\n";
  ShaderChunk.fog_vertex = "#ifdef USE_FOG\nvFogRay = mvPosition.xyz * mat3(viewMatrix);\n#endif\n";
  ShaderChunk.fog_pars_fragment =
    "#ifdef USE_FOG\nvarying vec3 vFogRay;\nuniform float fogNear;\nuniform float fogFar;\n#endif\n";
  ShaderChunk.fog_fragment = "";
  const colour = "gl_FragColor = vec4( outgoingLight, diffuseColor.a );";
  ShaderChunk.opaque_fragment = once(
    ShaderChunk.opaque_fragment,
    colour,
    `${colour}
#ifdef USE_FOG
{
  float sunSide = 0.5 + 0.5 * dot(normalize(vFogRay.xz + vec2(1e-5, 0.0)), vec2(${x.toFixed(5)}, ${y.toFixed(5)}));
  vec3 haze = mix(${glsl(away)}, ${glsl(towards)}, sunSide * sunSide);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, haze, smoothstep(fogNear, fogFar, length(vFogRay)));
}
#endif`,
  );
}
