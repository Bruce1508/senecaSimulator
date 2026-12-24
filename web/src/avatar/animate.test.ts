import { Group, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import {
  CROUCH_MPS,
  CROUCHED,
  GRAVITY_MPS2,
  JOG_MPS,
  JUMP_MPS,
  RUN_MPS,
  type State,
  step,
  WALK_MPS,
} from "../sim";
import { box, feetOf, level, standing, syntheticWorld } from "../testworld";
import { Animator, type Footing } from "./animate";
import { DEFAULT } from "./appearance";
import { BALL_AHEAD, type BoneName, body, proportions } from "./body";
import { rig } from "./build";

const DT = 1 / 60;
const UP = new Vector3(0, 1, 0);
const ANKLE_M = 0.108;
/** The ball of the foot's joint over its sole. */
const BALL_M = 0.03;

function walker(ground: (x: number, z: number) => number = () => 0) {
  const r = rig(body(proportions(DEFAULT)));
  const group = new Group();
  group.add(r.root);
  // Risers are vertical, so the ground's normal is a tread's: up, unless it slopes within a millimetre either way.
  const probe = (x: number, z: number): Footing => {
    const d = 1e-3;
    const dx = (ground(x + d, z) - ground(x - d, z)) / (2 * d);
    const dz = (ground(x, z + d) - ground(x, z - d)) / (2 * d);
    const normal = Math.hypot(dx, dz) > 2 ? UP : new Vector3(-dx, 1, -dz).normalize();
    return { y: ground(x, z), normal };
  };
  return { animator: new Animator(r, group, probe), group, rig: r };
}

interface Run {
  /** Each foot's lift-offs. */
  readonly lifts: number[];
  /** The furthest a planted ankle moved while down, metres. */
  readonly slide: number;
  /** The hips' lowest height over the lower planted sole, metres. */
  readonly hipMin: number;
  /** The hips' lowest height over the simulated feet, metres. */
  readonly overFeet: number;
  /** The largest gap between a planted ankle and the hips after the first second, horizontal, metres. */
  readonly reach: number;
  /** How far the ball of a planted foot was drawn over (+) or under (−) the ground, at most, metres. */
  readonly over: number;
  readonly under: number;
  /** The furthest that ball was drawn from where it was put down, horizontal, metres. */
  readonly ballSlide: number;
  /** The most the hips' height over the simulated feet changed in one frame, metres. */
  readonly jerk: number;
}

/** Moves the player along `path` (feet position at time t) and records what the feet and hips did. */
function run(
  path: (t: number) => Vector3,
  seconds: number,
  ground?: (x: number, z: number) => number,
  yaw?: (t: number) => number,
  stairs = false,
): Run {
  const { animator, rig: r } = walker(ground);
  const lifts = [0, 0];
  const planted: (Vector3 | undefined)[] = [undefined, undefined];
  let slide = 0;
  let hipMin = Number.POSITIVE_INFINITY;
  let reach = 0;
  let above = 0;
  let below = 0;
  let ballSlide = 0;
  let jerk = 0;
  let hipWas = 0;
  const balls: (Vector3 | undefined)[] = [undefined, undefined];
  const down = [0, 0];
  const drawn = new Vector3();
  let overFeet = Number.POSITIVE_INFINITY;
  const hip = new Vector3();
  for (let i = 0; i <= seconds / DT; i++) {
    const t = i * DT;
    const feet = path(t);
    animator.update({ feet, yaw: yaw?.(t) ?? 0, pitch: 0, grounded: true }, DT);
    r.root.updateWorldMatrix(true, true);
    r.bones.get("hips")?.getWorldPosition(hip);
    // Over the lower planted sole: what a body sinking between its feet would show.
    const soles = animator.feet.filter((f) => f.down).map((f) => f.ankle.y - ANKLE_M);
    if (i > 30) overFeet = Math.min(overFeet, hip.y - feet.y);
    // On stairs the simulated feet jump a riser in one step, so the hips are followed in the world.
    const height = hip.y - (stairs ? 0 : feet.y);
    if (i > 60) jerk = Math.max(jerk, Math.abs(height - hipWas));
    hipWas = height;
    if (i > 30 && soles.length > 0) {
      const over = hip.y - Math.min(...soles);
      hipMin = Math.min(hipMin, over);
    }
    animator.feet.forEach((f, k) => {
      const p = planted[k];
      if (f.down) {
        if (p === undefined) planted[k] = f.ankle.clone();
        else slide = Math.max(slide, Math.hypot(f.ankle.x - p.x, f.ankle.z - p.z));
      } else {
        if (p !== undefined) lifts[k] = (lifts[k] ?? 0) + 1;
        planted[k] = undefined;
      }
      r.bones.get(k === 0 ? "toesL" : "toesR")?.getWorldPosition(drawn);
      // A tenth of a second after its heel lands, the sole is flat.
      down[k] = f.down ? (down[k] ?? 0) + 1 : 0;
      if (i > 60 && (down[k] ?? 0) > 6) {
        // Going down stairs a foot may stand with its ball over the edge of the tread its ankle is on.
        const across = stairs ? [0, BALL_AHEAD] : [0];
        const under = Math.max(...across.map((d) => ground?.(drawn.x, drawn.z + d) ?? 0));
        const height = drawn.y - under - BALL_M;
        above = Math.max(above, height);
        below = Math.min(below, height);
        const ball = balls[k] ?? drawn.clone();
        balls[k] = ball;
        ballSlide = Math.max(ballSlide, Math.hypot(drawn.x - ball.x, drawn.z - ball.z));
      } else balls[k] = undefined;
      if (i > 60 && f.down)
        reach = Math.max(reach, Math.hypot(f.ankle.x - hip.x, f.ankle.z - hip.z));
    });
  }
  return { lifts, slide, hipMin, reach, overFeet, over: above, under: below, ballSlide, jerk };
}

/** Every planted foot is drawn where it was put, on the ground, and the body over it does not jolt. */
function onTheGround(r: Run) {
  expect(r.over, "a planted foot was drawn above the ground").toBeLessThan(0.01);
  expect(r.under, "a planted foot was drawn in the ground").toBeGreaterThan(-0.01);
  expect(r.ballSlide, "the ball of a planted foot slid").toBeLessThan(0.005);
  expect(r.jerk, "the hips jolted").toBeLessThan(0.034);
}

const straight = (speed: number) => (t: number) => new Vector3(0, 0, -speed * t);

describe("Animator", () => {
  it.each([
    ["walking", WALK_MPS],
    ["running", RUN_MPS],
  ])("keeps the planted foot still and steps with both feet when %s", (_, speed) => {
    const r = run(straight(speed), 8);
    expect(r.slide, "a planted foot slid along the ground").toBeLessThan(1e-6);
    for (const n of r.lifts) expect(n, "a foot stopped stepping").toBeGreaterThan(8 * 0.9 - 1);
    expect(r.reach, "an ankle trailed further from its hip than a leg reaches").toBeLessThan(0.75);
    onTheGround(r);
    expect(r.hipMin, "the hips sank: a foot was left out of reach").toBeGreaterThan(0.8);
  });

  it("walks over its feet: one foot is always down, and each passes from ahead of the hips to behind", () => {
    const { animator } = walker();
    const ahead = [0, 0];
    const behind = [0, 0];
    let airborne = 0;
    for (let i = 0; i < 6 / DT; i++) {
      // Standing first, as in play: the gait has to start from both feet together.
      const z = -WALK_MPS * Math.max(0, i * DT - 1);
      animator.update({ feet: new Vector3(0, 0, z), yaw: 0, pitch: 0, grounded: true }, DT);
      if (i < 3 / DT) continue;
      if (animator.feet.every((f) => !f.down)) airborne++;
      animator.feet.forEach((f, k) => {
        if (!f.down) return;
        ahead[k] = Math.max(ahead[k] ?? 0, z - f.ankle.z);
        behind[k] = Math.max(behind[k] ?? 0, f.ankle.z - z);
      });
    }
    expect(airborne, "frames of a walk with both feet off the ground").toBe(0);
    for (const k of [0, 1]) {
      expect(ahead[k], "a foot never landed ahead of the hips").toBeGreaterThan(0.2);
      expect(behind[k], "a foot lifted before the body passed over it").toBeGreaterThan(0.25);
    }
  });

  it.each([WALK_MPS, RUN_MPS])("swings each arm with the opposite leg at %s m/s", (speed) => {
    const { animator, group, rig: r } = walker();
    let together = 0;
    const at = (name: "handL" | "handR" | "footL" | "footR") => {
      const v = r.bones.get(name)?.getWorldPosition(new Vector3()) ?? new Vector3();
      return -v.z;
    };
    for (let i = 0; i < 5 / DT; i++) {
      animator.update({ feet: straight(speed)(i * DT), yaw: 0, pitch: 0, grounded: true }, DT);
      if (i < 2 / DT) continue;
      group.updateMatrixWorld(true);
      together += (at("handL") - at("handR")) * (at("footL") - at("footR"));
    }
    expect(together, "the arms swing with the leg on their own side").toBeLessThan(0);
  });

  it("stands still with both feet down once the player stops", () => {
    const path = (t: number) => new Vector3(0, 0, -WALK_MPS * Math.min(t, 2));
    const { animator } = walker();
    for (let i = 0; i < 4 / DT; i++)
      animator.update({ feet: path(i * DT), yaw: 0, pitch: 0, grounded: true }, DT);
    for (const f of animator.feet) expect(f.down).toBe(true);
    const [l, r] = animator.feet;
    expect(Math.abs((l?.ankle.z ?? 0) - (r?.ankle.z ?? 1)), "the feet stopped apart").toBeLessThan(
      0.08,
    );
  });

  it.each([1, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3])(
    "stops dead from a run after %s s without squatting",
    (stop) => {
      const r = run((t) => new Vector3(0, 0, -RUN_MPS * Math.min(t, stop)), 3);
      expect(r.overFeet, "the hips dropped into a squat").toBeGreaterThan(0.78);
      expect(r.jerk, "the hips jolted").toBeLessThan(0.03);
    },
  );

  it.each([1, 1.1, 1.2, 1.3, 1.4, 1.5])(
    "brings a foot under the body within a third of a second of stopping dead after %s s",
    (stop) => {
      const { animator } = walker();
      const at = (t: number) => -RUN_MPS * Math.min(t, stop);
      for (let i = 0; i <= (stop + 0.33) / DT; i++)
        animator.update(
          { feet: new Vector3(0, 0, at(i * DT)), yaw: 0, pitch: 0, grounded: true },
          DT,
        );
      const nearest = Math.min(...animator.feet.map((f) => Math.abs(f.ankle.z - at(stop))));
      expect(
        nearest,
        "both feet were left out in front, the body sitting behind them",
      ).toBeLessThan(0.1);
    },
  );

  it("steps around when the player turns on the spot", () => {
    const r = run(
      () => new Vector3(),
      3,
      undefined,
      (t) => Math.min(t, 1) * Math.PI,
    );
    for (const n of r.lifts) expect(n, "a foot did not step around").toBeGreaterThan(0);
    expect(r.slide).toBeLessThan(1e-6);
  });

  it.each([
    ["up", 1],
    ["down", -1],
  ])("puts each foot on its stair and keeps the hips up on the way %s", (_, way) => {
    // 0.17 m risers, 0.28 m treads, along −Z; the capsule's feet snap from tread to tread.
    const stairs = (_x: number, z: number) =>
      way * Math.max(0, Math.min(30, Math.floor(-z / 0.28))) * 0.17;
    const at = (t: number) => -WALK_MPS * t * 0.6;
    const r = run((t) => new Vector3(0, stairs(0, at(t)), at(t)), 6, stairs, undefined, true);
    onTheGround(r);
    expect(r.slide).toBeLessThan(1e-6);
    expect(r.overFeet, "the hips sank on the stairs").toBeGreaterThan(0.6);
    expect(r.hipMin, "a knee folded deeper than a stair needs").toBeGreaterThan(0.55);
  });

  it.each([
    ["up", 0.6, WALK_MPS],
    ["down", -0.6, WALK_MPS],
    ["up at a run", 0.36, 6],
    ["down at a run", -0.36, 6],
  ])("walks %s a slope with its soles on it and its hips over them", (_, rise, speed) => {
    const slope = (_x: number, z: number) => -z * rise;
    const r = run((t) => new Vector3(0, speed * t * rise, -speed * t), 5, slope);
    expect(r.slide).toBeLessThan(1e-6);
    expect(r.overFeet, "the hips sank on the slope").toBeGreaterThan(0.6);
    onTheGround(r);
    for (const n of r.lifts) expect(n, "a foot stopped stepping").toBeGreaterThan(3);
  });

  it("turns the body to face where it moves within half a second", () => {
    const { animator } = walker();
    for (let i = 0; i < 0.5 / DT; i++)
      animator.update(
        { feet: new Vector3(WALK_MPS * i * DT, 0, 0), yaw: 0, pitch: 0, grounded: true },
        DT,
      );
    expect(Math.abs(animator.facing - Math.PI / 2)).toBeLessThan(0.15);
  });
});

it("faces where it runs when the view looks back at it, and looks with the view when it stands", () => {
  const { animator, rig: r } = walker();
  const head = () => {
    r.root.updateWorldMatrix(true, true);
    const ahead = new Vector3(0, 0, 1).transformDirection(
      (r.bones.get("head") ?? r.root).matrixWorld,
    );
    return Math.atan2(ahead.x, ahead.z);
  };
  // The view looks north (yaw 0) while the feet run south, towards it.
  const feet = new Vector3();
  for (let i = 0; i < 120; i++) {
    feet.z += 6 / 60;
    animator.update({ feet: feet.clone(), yaw: 0, pitch: 0, grounded: true }, 1 / 60);
  }
  expect(Math.abs(head()), "the head was turned off its course").toBeLessThan(0.25);
  const aside = Math.PI - 0.8;
  for (let i = 0; i < 120; i++)
    animator.update({ feet: feet.clone(), yaw: aside, pitch: 0, grounded: true }, 1 / 60);
  expect(Math.abs(head()), "the head did not follow the view").toBeGreaterThan(0.5);
});

it("turns at a walk with its feet under it, on the ball of the standing foot", () => {
  for (const degrees of [45, 90, -90, 135, -135, 180]) {
    const angle = (degrees * Math.PI) / 180;
    // The gait cycle takes a second, so these moments cover it.
    for (let turn = 120; turn < 180; turn += 1) {
      const { animator, rig: r } = walker();
      const feet = new Vector3();
      const balls: (Vector3 | undefined)[] = [undefined, undefined];
      let slid = 0;
      let lifted = 0;
      let hops = 0;
      let left = 0;
      let longest = 0;
      for (let i = 0; i < turn + 60; i++) {
        const a = i >= turn ? angle : 0;
        const way = new Vector3(Math.sin(a), 0, -Math.cos(a));
        feet.addScaledVector(way, WALK_MPS * DT);
        animator.update({ feet: feet.clone(), yaw: 0, pitch: 0, grounded: true }, DT);
        if (i < turn) continue;
        r.root.updateWorldMatrix(true, true);
        if (!animator.feet.some((f) => f.down)) hops++;
        const ahead = animator.feet.map((f) => f.ankle.clone().sub(feet).dot(way));
        left = Math.max(...ahead) < -0.15 ? left + 1 : 0;
        longest = Math.max(longest, left);
        animator.feet.forEach((f, k) => {
          if (!f.down) {
            balls[k] = undefined;
            return;
          }
          const ball = new Vector3();
          r.bones.get(k === 0 ? "toesL" : "toesR")?.getWorldPosition(ball);
          const from = balls[k] ?? ball;
          balls[k] = from;
          slid = Math.max(slid, Math.hypot(ball.x - from.x, ball.z - from.z));
          lifted = Math.max(lifted, ball.y - BALL_M);
        });
      }
      const when = `${degrees} degrees at frame ${turn}`;
      expect(longest, `${when}: frames the body ran ahead of both feet`).toBeLessThan(5);
      expect(hops, `${when}: both feet were off the ground at a walk`).toBeLessThan(2);
      expect(slid, `${when}: the ball slid`).toBeLessThan(0.13);
      expect(lifted, `${when}: the standing foot floated`).toBeLessThan(0.13);
    }
  }
});

it("tucks its legs in a jump, reaches for the ground, and takes the landing in its knees", () => {
  const { animator, rig: r } = walker();
  const hip = new Vector3();
  const height = (t: number) => Math.max(0, 3 * t - (9.81 * t * t) / 2);
  const poses = Array.from({ length: 120 }, (_, i) => {
    const t = i * DT - 0.5;
    const y = t > 0 ? height(t) : 0;
    animator.update({ feet: new Vector3(0, y, 0), yaw: 0, pitch: 0, grounded: y === 0 }, DT);
    r.root.updateWorldMatrix(true, true);
    r.bones.get("hips")?.getWorldPosition(hip);
    const ankle = Math.min(...animator.feet.map((f) => f.ankle.y));
    return { t, ankle, hips: hip.y - y, leg: hip.y - ankle };
  });
  const at = (t: number) => poses.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  const land = 6 / 9.81;
  const standing = at(-0.1);
  expect(at(land / 2).leg, "the legs hang straight at the top").toBeLessThan(standing.leg - 0.2);
  expect(at(land - 0.03).leg, "the legs land folded").toBeGreaterThan(standing.leg - 0.08);
  const after = poses.filter((p) => p.t > land);
  const low = Math.min(...after.map((p) => p.hips));
  expect(low, "the knees took no fall").toBeLessThan(standing.hips - 0.06);
  expect(low, "the landing ended in a squat").toBeGreaterThan(standing.hips - 0.2);
  expect(at(land + 0.7).hips).toBeCloseTo(standing.hips, 1);
  poses.slice(1).forEach((p, i) => {
    const was = poses[i]?.ankle ?? p.ankle;
    expect(Math.abs(p.ankle - was), `the feet snapped at ${p.t.toFixed(2)} s`).toBeLessThan(0.09);
  });
});

it("lands a running jump on one foot with the other already swinging through", () => {
  // Jumps from six moments of the stride, so the legs do not happen to be right.
  for (const jump of [90, 98, 106, 114, 122, 130]) {
    const { animator } = walker();
    let front = Number.POSITIVE_INFINITY;
    for (let i = 0; i < jump + 80; i++) {
      const t = Math.max(0, i - jump) * DT;
      const y = Math.max(0, 3 * t - (9.81 * t * t) / 2);
      const z = RUN_MPS * i * DT;
      animator.update({ feet: new Vector3(0, y, z), yaw: 0, pitch: 0, grounded: y === 0 }, DT);
      if (t > 6 / 9.81)
        front = Math.min(front, Math.max(...animator.feet.map((f) => f.ankle.z - z)));
    }
    expect(front, `jump at ${jump}: both legs were left behind, as if kneeling`).toBeGreaterThan(
      -0.3,
    );
  }
});

it("keeps its legs moving through a running jump: a pose held in the air looks like a figure slid along", () => {
  const { animator } = walker();
  const jump = 100;
  const land = Math.floor(((2 * JUMP_MPS) / GRAVITY_MPS2) * 60);
  let was: number[] = [];
  for (let i = 0; i < jump + land; i++) {
    const t = Math.max(0, i - jump) * DT;
    const y = Math.max(0, JUMP_MPS * t - (GRAVITY_MPS2 * t * t) / 2);
    const z = RUN_MPS * i * DT;
    animator.update({ feet: new Vector3(0, y, z), yaw: 0, pitch: 0, grounded: y === 0 }, DT);
    // Every sixth frame against the one before, once the legs have left the take-off behind.
    if (i < jump + 12 || (i - jump) % 6 !== 0) continue;
    const now = animator.feet.flatMap((f) => [f.ankle.y - y, f.ankle.z - z]);
    const moved = Math.hypot(...now.map((v, k) => v - (was[k] ?? v)));
    if (was.length > 0)
      expect(moved, `held still ${t.toFixed(2)} s into the jump`).toBeGreaterThan(0.04);
    was = now;
  }
  expect(was, "never left the ground").not.toHaveLength(0);
});

it("points its toes in a running jump whatever the stride: a heel just landed must not keep them raised", () => {
  for (let jump = 90; jump < 120; jump++) {
    const { animator, rig: r } = walker();
    for (let i = 0; i < jump + 18; i++) {
      const t = Math.max(0, i - jump) * DT;
      const y = Math.max(0, JUMP_MPS * t - (GRAVITY_MPS2 * t * t) / 2);
      const feet = new Vector3(0, y, RUN_MPS * i * DT);
      animator.update({ feet, yaw: 0, pitch: 0, grounded: y === 0 }, DT);
    }
    r.root.updateWorldMatrix(true, true);
    for (const side of ["L", "R"] as const) {
      const heel = r.bones.get(`foot${side}`)?.getWorldPosition(new Vector3()).y ?? 0;
      const toes = r.bones.get(`toes${side}`)?.getWorldPosition(new Vector3()).y ?? 0;
      expect(heel - toes, `jump at ${jump}: the toes of ${side} are up`).toBeGreaterThan(0.078);
    }
  }
});

/** Runs or walks the player at a wall `high` and `deep`, presses jump, and hands every frame of it to `look`. */
function cross(
  input: { run: boolean; z: number; speed: number; presses: number },
  high: number,
  deep: number,
  look: (r: ReturnType<typeof rig>, s: State, frame: number) => void,
): State[] {
  const world = syntheticWorld(level(0, -50, 50, -50, 50), box([-5, 0, -1 - deep], [5, high, -1]));
  const { animator, rig: r } = walker((_, z) => (z <= -1 && z >= -1 - deep ? high : 0));
  let state: State = { ...standing([0, 0, input.z]), vz: -input.speed };
  const states: State[] = [];
  const keys = { forward: 1, right: 0, run: input.run, yaw: 0, pitch: 0 };
  for (let i = 0; i < 110; i++) {
    const press = i === input.presses;
    state = step(state, { ...keys, forward: i < 70 ? 1 : 0, jump: press, hold: press }, DT, world);
    states.push(state);
    animator.update(
      {
        feet: new Vector3(...feetOf(state)),
        yaw: 0,
        pitch: 0,
        grounded: state.grounded,
        crouch: (1 - state.height) / (1 - CROUCHED),
        traverse: state.traverse,
      },
      DT,
    );
    r.root.updateWorldMatrix(true, true);
    look(r, state, i);
  }
  return states;
}

describe.each([
  ["vault", { run: true, z: 4, speed: RUN_MPS, presses: 26 }, 0.92, 0.12],
  ["vault", { run: true, z: 4, speed: RUN_MPS, presses: 26 }, 0.6, 0.5],
  ["climb", { run: false, z: -0.4, speed: 0, presses: 3 }, 1.1, 2],
  ["climb", { run: false, z: 0.5, speed: WALK_MPS, presses: 20 }, 0.47, 2],
] as const)("a %s (%o) over %f m", (kind, input, high, deep) => {
  it("takes no foot, knee or hand through the obstacle, and jolts nothing", () => {
    const at = new Vector3();
    const was = new Map<string, Vector3>();
    let through = 0;
    let where = "";
    let fastest = 0;
    let jolt = 0;
    let rate: number | undefined;
    const states = cross(input, high, deep, (r, s, i) => {
      for (const name of ["footL", "footR", "toesL", "toesR", "shinL", "shinR", "handL", "handR"]) {
        r.bones.get(name as BoneName)?.getWorldPosition(at);
        const inside = Math.min(high - at.y, -1 - at.z, at.z + 1 + deep);
        if (inside > through) [through, where] = [inside, `${name} at frame ${i}`];
        const from = was.get(name);
        if (from !== undefined && s.traverse !== undefined)
          fastest = Math.max(fastest, from.distanceTo(at) / DT);
        was.set(name, at.clone());
      }
      r.bones.get("hips")?.getWorldPosition(at);
      const hips = was.get("hips");
      const now = hips === undefined ? 0 : at.y - hips.y;
      if (rate !== undefined && i > 1 && !s.grounded) jolt = Math.max(jolt, Math.abs(now - rate));
      rate = now;
      was.set("hips", at.clone());
    });
    expect(states.some((s) => s.traverse?.kind === kind)).toBe(true);
    expect(through, `inside the obstacle: ${where}`).toBeLessThan(0.05);
    expect(fastest, "a limb snapped from one place to another, m/s").toBeLessThan(16);
    expect(jolt, "the hips changed speed at once, metres a frame").toBeLessThan(0.05);
  });

  it("bears on the obstacle with a hand, or steps over one too low to need it", () => {
    const at = new Vector3();
    let nearest = Number.POSITIVE_INFINITY;
    cross(input, high, deep, (r, s) => {
      const over = s.traverse;
      if (over === undefined) return;
      for (const name of ["handL", "handR"] as const) {
        r.bones.get(name)?.getWorldPosition(at);
        nearest = Math.min(nearest, Math.hypot(at.y - high, at.z - over.grip[2]));
      }
    });
    if (high > 0.62) expect(nearest).toBeLessThan(0.13);
    else expect(nearest).toBeGreaterThan(0.13);
  });
});

it("keeps its feet planted through a crouched walk, with the hips well under a standing walk's", () => {
  const { animator, rig: r } = walker();
  const [hip, was] = [new Vector3(), [undefined, undefined] as (Vector3 | undefined)[]];
  let [highest, slide] = [0, 0];
  for (let i = 0; i < 180; i++) {
    const feet = new Vector3(0, 0, -CROUCH_MPS * i * DT);
    animator.update({ feet, yaw: 0, pitch: 0, grounded: true, crouch: 1 }, DT);
    r.root.updateWorldMatrix(true, true);
    r.bones.get("hips")?.getWorldPosition(hip);
    if (i > 30) highest = Math.max(highest, hip.y);
    animator.feet.forEach((f, k) => {
      const p = was[k];
      if (f.down && p !== undefined) slide = Math.max(slide, f.ankle.distanceTo(p));
      was[k] = f.down ? (p ?? f.ankle.clone()) : undefined;
    });
  }
  expect(highest).toBeLessThan(0.68);
  expect(slide).toBeLessThan(1e-6);
});

it("keeps its knees ahead of its hips' sides however steep the stairs it runs up or down", () => {
  const [hip, knee, ankle, chest] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  for (const speed of [WALK_MPS, JOG_MPS, RUN_MPS])
    for (const slope of [0.45, 0.6, -0.45, -0.6])
      for (const start of [0, 0.1, 0.2, 0.3]) {
        const stair = (z: number) => Math.ceil((-z - 3 - start) / 0.3) * 0.3 * slope;
        const ground = (_: number, z: number) => (z > -3 - start ? 0 : stair(z));
        const { animator, rig: r } = walker(ground);
        for (let i = 0; i < 100; i++) {
          const feet = new Vector3(0, 0, -speed * i * DT);
          feet.y = ground(0, feet.z);
          animator.update({ feet, yaw: 0, pitch: 0, grounded: true }, DT);
          r.root.updateWorldMatrix(true, true);
          r.bones.get("chest")?.getWorldPosition(chest);
          for (const side of ["L", "R"] as const) {
            r.bones.get(`thigh${side}`)?.getWorldPosition(hip);
            r.bones.get(`shin${side}`)?.getWorldPosition(knee);
            r.bones.get(`foot${side}`)?.getWorldPosition(ankle);
            expect(
              Math.abs(knee.x - hip.x),
              `knee ${side} out sideways at ${speed} m/s, slope ${slope}, frame ${i}`,
            ).toBeLessThan(0.16);
          }
        }
      }
});

it("lets go of the obstacle without a flick when a vault is cut short", () => {
  const run = { run: true, z: 4, speed: RUN_MPS, presses: 26 };
  const states = cross(run, 0.92, 0.12, () => {});
  const over = states.filter((s) => s.traverse !== undefined);
  for (let cut = 2; cut < over.length; cut++) {
    const { animator, rig: r } = walker((_, z) => (z <= -1 && z >= -1.12 ? 0.92 : 0));
    const was = { handL: new Vector3(), handR: new Vector3() };
    const show = (s: State, traverse: State["traverse"]) => {
      animator.update(
        { feet: new Vector3(...feetOf(s)), yaw: 0, pitch: 0, grounded: false, crouch: 0, traverse },
        DT,
      );
      r.root.updateWorldMatrix(true, true);
      return (["handL", "handR"] as const).map((name) => {
        const at = r.bones.get(name)?.getWorldPosition(new Vector3()) ?? new Vector3();
        const moved = at.distanceTo(was[name]);
        was[name].copy(at);
        return moved;
      });
    };
    for (const s of over.slice(0, cut)) show(s, s.traverse);
    const last = over[cut - 1] as State;
    for (let i = 0; i < 10; i++)
      expect(
        Math.max(...show(last, undefined)),
        `a hand's way in frame ${i} after step ${cut} of the vault, the last`,
      ).toBeLessThan(0.15);
  }
});
