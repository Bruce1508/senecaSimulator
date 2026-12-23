import { Box3, Vector3 } from "three";
import { expect, test } from "vitest";
import {
  FAR_FADE,
  farBox,
  NEAR_BOX_M,
  NEAR_MAP_PX,
  NEAR_STEP_TEXELS,
  shadowCentre,
  sunAt,
} from "./sun";

const STEP = (NEAR_STEP_TEXELS * NEAR_BOX_M) / NEAR_MAP_PX;
const SUNS = [
  [197, 40],
  [216, 35],
  [231, 28],
  [244, 19],
] as const;

test("azimuth runs clockwise from north, with north at -Z", () => {
  expect(sunAt(90, 0).direction.distanceTo(new Vector3(1, 0, 0))).toBeLessThan(1e-9);
  expect(sunAt(180, 0).direction.distanceTo(new Vector3(0, 0, 1))).toBeLessThan(1e-9);
});

test.each(SUNS)(
  "at %i°, %i° the near box moves in whole steps and stays within half a step of the view",
  (a, e) => {
    const sun = sunAt(a, e);
    for (const at of [
      new Vector3(),
      new Vector3(12.345, 3.2, -98.76),
      new Vector3(-61.3, 11, 140.02),
    ]) {
      const centre = shadowCentre(at, sun);
      for (const axis of [sun.across, sun.along, sun.direction]) {
        const steps = centre.dot(axis) / STEP;
        expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-6);
        expect(Math.abs(centre.dot(axis) - at.dot(axis))).toBeLessThanOrEqual(STEP / 2 + 1e-9);
      }
    }
  },
);

test.each(SUNS)(
  "at %i°, %i° the far box holds every corner of the bounds inside its fade",
  (a, e) => {
    const sun = sunAt(a, e);
    const bounds = new Box3(new Vector3(-205, 9, -91), new Vector3(207, 66, 225));
    const { centre, width, height, depth } = farBox(bounds, sun);
    for (const x of [bounds.min.x, bounds.max.x])
      for (const y of [bounds.min.y, bounds.max.y])
        for (const z of [bounds.min.z, bounds.max.z]) {
          const from = new Vector3(x, y, z).sub(centre);
          const inside = 0.5 - FAR_FADE + 1e-9;
          expect(Math.abs(from.dot(sun.across)) / width).toBeLessThanOrEqual(inside);
          expect(Math.abs(from.dot(sun.along)) / height).toBeLessThanOrEqual(inside);
          expect(Math.abs(from.dot(sun.direction))).toBeLessThanOrEqual(depth / 2 + 1e-9);
        }
  },
);
