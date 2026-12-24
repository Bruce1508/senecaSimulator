import { type Box3, Vector3 } from "three";

const DEG = Math.PI / 180;

/** The direction towards the sun, and the two axes across its light: those of a shadow camera with its up towards +Y. */
export interface Sun {
  readonly direction: Vector3;
  readonly across: Vector3;
  readonly along: Vector3;
}

/** The sun at a compass azimuth and an elevation in degrees, in the runtime frame (X east, Y up, Z south). */
export function sunAt(azimuth_deg: number, elevation_deg: number): Sun {
  const [azimuth, elevation] = [azimuth_deg * DEG, elevation_deg * DEG];
  const direction = new Vector3(
    Math.sin(azimuth) * Math.cos(elevation),
    Math.sin(elevation),
    -Math.cos(azimuth) * Math.cos(elevation),
  );
  const across = new Vector3(0, 1, 0).cross(direction).normalize();
  return { direction, across, along: direction.clone().cross(across) };
}

/** 16:00 on 5 October at the campus: long shadows, paths still lit. The only place that names a sun angle. */
export const SUN = sunAt(231, 28);

/** The near shadow map: this square around the view, moved in steps of whole texels and redrawn only after one. */
export const NEAR_BOX_M = 48;
export const NEAR_MAP_PX = 2048;
export const NEAR_STEP_TEXELS = 160;
/** The far shadow map: the whole slice, drawn once. Its shadows fade out over this share of each side. */
export const FAR_MAP_PX = [4096, 2048] as const;
export const FAR_FADE = 0.05;
/** The avatar's own shadow map: this square around the figure, redrawn every frame with nothing else in it. */
export const AVATAR_BOX_M = 2.8;
export const AVATAR_MAP_PX = 512;
/** How far down-sun the avatar's shadow falls: from a jump onto the ground at this sun's 28°, and onto a near wall. */
export const AVATAR_CAST_M = 8;
/** The avatar's layer: its own shadow camera sees only this, and the campus shadow maps, which stay static, do not. */
export const AVATAR_LAYER = 1;

/**
 * The near box's centre for a view centred on `at`, on a grid along the light's axes: shadow edges stay put while the
 * view moves instead of shimmering, and the map stays valid until the view leaves its cell.
 */
export function shadowCentre(at: Vector3, { direction, across, along }: Sun = SUN): Vector3 {
  const step = (NEAR_STEP_TEXELS * NEAR_BOX_M) / NEAR_MAP_PX;
  const centre = new Vector3();
  for (const axis of [across, along, direction])
    centre.addScaledVector(axis, Math.round(at.dot(axis) / step) * step);
  return centre;
}

/** A box along the light's axes, in metres. */
export interface ShadowBox {
  readonly centre: Vector3;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
}

/** The smallest box along the light's axes that keeps `bounds` clear of the far map's fade. */
export function farBox({ min, max }: Box3, { direction, across, along }: Sun = SUN): ShadowBox {
  const middle = min.clone().add(max).multiplyScalar(0.5);
  const half = max.clone().sub(min).multiplyScalar(0.5);
  const span = (axis: Vector3) =>
    2 * (Math.abs(axis.x) * half.x + Math.abs(axis.y) * half.y + Math.abs(axis.z) * half.z);
  const unfaded = 1 - 2 * FAR_FADE;
  return {
    centre: middle,
    width: span(across) / unfaded,
    height: span(along) / unfaded,
    depth: span(direction),
  };
}
