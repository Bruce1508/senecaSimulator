import { BufferAttribute, BufferGeometry, Group, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import { expect, test } from "vitest";
import { DEFAULT } from "./appearance";
import { body, proportions } from "./body";
import { type Avatar, rig } from "./build";
import { Figure, groundProbe } from "./figure";

/** A 40 m square that rises `slope` metres per metre along x, wound up or down. */
function ground(slope: number, up = true): MeshBVH {
  const y = (x: number) => slope * x;
  const g = new BufferGeometry();
  const corners = [-20, y(-20), -20, 20, y(20), -20, 20, y(20), 20, -20, y(-20), 20];
  g.setAttribute("position", new BufferAttribute(Float32Array.from(corners), 3));
  g.setIndex(up ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3]);
  return new MeshBVH(g);
}

function figure(idles: boolean) {
  const group = new Group();
  const made = rig(body(proportions(DEFAULT)));
  group.add(made.root);
  // The figure drives only the rig and the group; the meshes need a GPU's canvas textures.
  const avatar = { group, rig: made, look: DEFAULT, apply: async () => {} } as unknown as Avatar;
  return new Figure(avatar, ground(0), idles);
}

test("the ground probe gives the height and an upward normal whichever way the ground is wound, and nothing past its reach", () => {
  for (const up of [true, false]) {
    const probe = groundProbe(ground(0.5, up));
    const hit = probe(2, 1, 2, 3);
    expect(hit?.y).toBeCloseTo(1, 5);
    expect(hit?.normal.y).toBeCloseTo(1 / Math.hypot(1, 0.5), 5);
    expect(hit?.normal.x).toBeLessThan(0);
    expect(probe(2, 1, 2, 0.5)).toBeUndefined();
  }
});

test("with reduced motion a standing figure comes to rest, so the page can stop drawing; otherwise it breathes on", () => {
  const stand = { feet: new Vector3(1, 0, 1), yaw: 0.4, pitch: 0, grounded: true };
  const [calm, lively] = [figure(false), figure(true)];
  for (let i = 0; i < 180; i++) for (const f of [calm, lively]) f.follow(stand, 1 / 60);
  expect(calm.moves).toBe(false);
  expect(lively.moves).toBe(true);
  calm.follow({ ...stand, yaw: 0.5 }, 1 / 60);
  expect(calm.moves, "a turn wakes it").toBe(true);
});

test.each([60, 10, 1])(
  "at %i frames a second, what is drawn when the page stops drawing is what a later redraw shows",
  (fps) => {
    const f = figure(false);
    const drawn = () =>
      [...f.avatar.rig.bones.values()].flatMap((b) => [
        ...b.position.toArray(),
        ...b.quaternion.toArray(),
      ]);
    let y = 0.3;
    let fall = 0;
    let atRest: number[] | undefined;
    for (let i = 0; i < 1200; i++) {
      fall += 9.81 / fps;
      y = Math.max(0, y - fall / fps);
      f.follow({ feet: new Vector3(0, y, 0), yaw: 0.4, pitch: 0, grounded: y === 0 }, 1 / fps);
      if (!f.moves) atRest ??= drawn();
    }
    expect(atRest, "it never came to rest").toBeDefined();
    const moved = drawn().map((v, i) => Math.abs(v - (atRest?.[i] ?? Number.NaN)));
    expect(Math.max(...moved), "a joint moved after the figure came to rest").toBeLessThan(1e-4);
  },
);

test("the creator's poses play on the spot, and never move the player's feet", () => {
  const f = figure(true);
  const at = new Vector3(3, 1.5, -2);
  for (const pose of ["stand", "walk", "run"] as const)
    for (let i = 0; i < 120; i++) {
      f.show(pose, at, 0.8, 1 / 60);
      const { position } = f.avatar.group;
      expect(Math.hypot(position.x - at.x, position.z - at.z)).toBeLessThan(0.12);
      expect(Math.abs(position.y - at.y)).toBeLessThan(0.25);
    }
  expect(at.toArray()).toEqual([3, 1.5, -2]);
});
