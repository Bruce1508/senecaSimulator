import { ShaderChunk } from "three";
import { FAR_FADE } from "./sun";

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
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS == 2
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
  return lit;
}
#endif
`;

/**
 * One sun with two shadow maps: directional light 0 is shaded by its own map near the view and by light 1's map beyond
 * it, and light 1 only carries that map. A scene with one light keeps three's shading.
 */
export function joinSunShadows(): void {
  ShaderChunk.shadowmap_pars_fragment += SUN_SHADOW;
  ShaderChunk.lights_fragment_begin = once(
    ShaderChunk.lights_fragment_begin,
    `${SHADOW}\n\t\t#endif\n\t\t${LIT}`,
    `#if NUM_DIR_LIGHT_SHADOWS == 2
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
