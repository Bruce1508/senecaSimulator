import { Euler, Matrix4, type Object3D, Quaternion, Vector3 } from "three";
import { CROUCHED, JUMP_MPS } from "../sim";
import type { Traverse } from "../traverse";
import {
  BALL_AHEAD as BALL,
  type BoneName,
  REFERENCE_HEIGHT_M,
  SIDES,
  type Side,
  sign,
  smoothstep,
} from "./body";
import type { Rig } from "./build";

/** The walkable ground under a point, world frame. */
export interface Footing {
  readonly y: number;
  /** Unit, pointing up out of the ground. */
  readonly normal: Vector3;
}

/** The ground under (x, z), searched down from `fromY` for `depth` metres; undefined if there is none. */
export type Probe = (x: number, z: number, fromY: number, depth: number) => Footing | undefined;

/** What the animation follows: the simulated player as drawn this frame. */
export interface Motion {
  /** The capsule's feet, world frame, interpolated between steps. */
  readonly feet: Vector3;
  /** The view's yaw and pitch (yaw 0 looks north, −Z). */
  readonly yaw: number;
  readonly pitch: number;
  readonly grounded: boolean;
  /** How far the player is into a crouch, 0 to 1. */
  readonly crouch?: number;
  /** The vault or climb the player is in the middle of. */
  readonly traverse?: Traverse | undefined;
}

/** The gait cycle's rate by speed, cycles a second: a walk at 2 m/s takes 0.9 m steps, a run at 8 m/s 2 m. */
const CYCLE_HZ: readonly (readonly [number, number])[] = [
  [0, 0.8],
  [1.4, 1.0],
  [2, 1.25],
  [3, 1.32],
  [6, 1.75],
  [9, 2.2],
];

/** The rest ankle's height over the sole, in the rig's metres. */
const ANKLE = 0.108;
/** The toes ahead of the ball. */
const TOES = 0.06;
/** The ball's joint below the ankle's. */
const BALL_DROP = 0.078;
const HIP_WIDTH = 0.095;
/** Above this a step is a run: feet leave the ground together and land further ahead. */
const RUN_FROM_MPS = 2.2;
const RUN_FULL_MPS = 4.5;
const MOVING_MPS = 0.2;
/** The share of a stance the foot spends ahead of its hip: less than half, as the trailing heel lifts to reach. */
const LEAD = 0.3;
const RUN_LEAD = 0.32;
/** How far the head turns from the body, radians, before the body turns after it. */
const LOOK_LIMIT = 1.1;
/**
 * The most the hips drop to reach a foot, in the rig's metres, on the level and more on a stair or hill: further than
 * this, the foot steps instead, or a dead stop from a run would end in a squat.
 */
const LEVEL_DROP = 0.09;
const MAX_DROP = 0.3;

/** How fast the body's height follows the feet's up a stair, radians a second. */
const FOLLOW = 12;
/** The share of a swing after which the landing spot stays. */
const COMMIT = 0.6;
/** Over this the body is turning round and not just round a bend. */
const TURNING = 0.37;
/** A body this far off the way it goes, radians, is as good as facing the other way. */
const ASKEW = 0.8;
/** Once the front foot is no further ahead of the hips than this, the back one steps. */
const AHEAD_M = 0.05;
/** In a full crouch the hips come down and back by these, metres of the rig, and the trunk leans by this, radians. */
const SQUAT = 0.37;
const SIT_BACK = 0.1;
const STOOP = 0.62;
/** Crossing an obstacle on one hand, the body comes down to it by this and leans over it by this. */
const VAULT_DROP = 0.17;
const VAULT_LEAN = 0.42;
const VAULT_ROLL = 0.32;
/** Lower than this an obstacle is stepped onto without the hands, metres. */
const HANDS_FROM_M = 0.62;
/** Speeding up and slowing down lean the trunk by this, radians per m/s², at most by the second. */
const PUSH_LEAN = 0.013;
const MAX_PUSH = 0.17;
/** The most one update moves the figure on, seconds, however long the frame took. */
export const MAX_STEP_S = 0.1;
/** The hips settle towards a leg's full reach without ever quite arriving, so short of it by this is on the ground. */
const SLACK = 0.0005;
/** How far the toes are raised as the heel lands, radians, and how long the sole takes to come down, seconds. */
const TOES_UP = 0.3;
const STRIKE_S = 0.09;
/** How far the collar bones come down with the arms, radians. */
const SHOULDER_DROP = 0.15;
/** The heel behind the ankle. */
const HEEL = 0.05;
/** An ankle's distance from its hip with the leg folded as far as it goes. */
const FOLDED = 0.31;
/** The furthest an ankle and hip turn a foot from the body's heading, radians. */
const TWIST = 0.5;
/** The furthest a foot rolls onto its ball, radians. */
const MAX_ROLL = 1.3;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
/** A steady sweep from `a` to `b` through `m` halfway: unlike an ease between poses, it never comes to rest in one. */
const sweep = (a: number, m: number, b: number, t: number): number =>
  lerp(a, b, t) + 4 * t * (1 - t) * (m - (a + b) / 2);
const damp = (rate: number, dt: number): number => 1 - Math.exp(-rate * dt);

export function cycleHz(speed: number): number {
  for (let i = 1; i < CYCLE_HZ.length; i++) {
    const [s1, f1] = CYCLE_HZ[i] ?? [9, 2.2];
    const [s0, f0] = CYCLE_HZ[i - 1] ?? [0, 0.8];
    if (speed <= s1) return lerp(f0, f1, (speed - s0) / (s1 - s0));
  }
  return 2.2;
}

/** A critically damped spring towards a moving target. */
class Spring {
  value: number;
  velocity = 0;
  constructor(value = 0) {
    this.value = value;
  }
  step(target: number, omega: number, dt: number): number {
    const x = this.value - target;
    const e = Math.exp(-omega * dt);
    const v = this.velocity;
    this.value = target + (x + (v + omega * x) * dt) * e;
    this.velocity = (v - (v + omega * x) * omega * dt) * e;
    return this.value;
  }
}

interface Foot {
  readonly side: Side;
  /** Where the ankle stands while the foot is down, world frame. */
  readonly plant: Vector3;
  readonly normal: Vector3;
  /** Where the swing left from and where it lands. */
  readonly lift: Vector3;
  /** The lift-off's place relative to the body: a run's swing is thrown from the hip, not across the ground. */
  readonly from: Vector3;
  readonly target: Vector3;
  readonly targetNormal: Vector3;
  /** Progress through a swing, 0 to 1, or −1 while the foot is down. */
  swing: number;
  /** Where the toes point, radians about +Y as `facing`: kept while the foot is down, whatever the hips do. */
  yaw: number;
  yawFrom: number;
  /** 1 as the heel lands, 0 once the sole is flat. */
  strike: number;
  /** How far the foot is rolled onto its ball, radians. */
  pitch: number;
  /** Seconds the swing lasts. */
  swingTime: number;
  /** The ankle drawn this frame, world frame, before the heel lifts. */
  readonly ankle: Vector3;
}

const UP = new Vector3(0, 1, 0);
const X = new Vector3(1, 0, 0);
const Z = new Vector3(0, 0, 1);

/** The rotation that takes the frame (a0, p0) onto (a1, p1): each an axis and a direction across it. */
function frameTo(a0: Vector3, p0: Vector3, a1: Vector3, p1: Vector3): Quaternion {
  const basis = (a: Vector3, p: Vector3) => {
    const x = a.clone().normalize();
    const y = p.clone().addScaledVector(x, -p.dot(x)).normalize();
    return new Matrix4().makeBasis(x, y, x.clone().cross(y));
  };
  return new Quaternion().setFromRotationMatrix(basis(a1, p1).multiply(basis(a0, p0).transpose()));
}

const yxz = (x: number, y: number, z: number) =>
  new Quaternion().setFromEuler(new Euler(x, y, z, "YXZ"));

/** How far through its swing one foot is as the other lands, when a swing takes this `share` of a stride. */
const midSwing = (share: number) => Math.max(0, (share - 0.5) / share);

/**
 * Drives the rig from the simulated player, every rendered frame: the feet step and stay where they land, the legs
 * reach them, the hips bob and sway, the arms swing against the legs, the body leans into speed and turns, the head
 * looks where the view looks, and the lids blink. Nothing here changes the simulation: the avatar's feet follow the
 * capsule and the ground, never the other way round.
 */
export class Animator {
  readonly #rig: Rig;
  readonly #group: Object3D;
  readonly #probe: Probe;
  readonly #scale: number;
  readonly #idles: boolean;
  readonly #restAt = new Map<BoneName, Vector3>();
  readonly #feet: Foot[];
  #facing = 0;
  #yawRate = 0;
  readonly #root = new Vector3();
  readonly #rootY = new Spring();
  /** The average climb beyond the ground's own slope, m/s. */
  #stairs = 0;
  /** Metres climbed per metre forward. */
  #grade = 0;
  readonly #last = new Vector3();
  readonly #velocity = new Vector3();
  #speed = 0;
  #gait = 0;
  #swingAmp = 0;
  #phase = 0;
  /** The gait's cycles a second now. */
  #hz = 0;
  /** The phase the body moves to: it catches up when the feet move the gait's clock on, where a jump would jolt. */
  #beat = 0;
  #airborne = 0;
  /** How far the arms and trunk are into a jump, and into its fall: they ease in and out where the feet land at once. */
  #aloft = 0;
  #falling = 0;
  /** Which knee leads in a jump off a run, as the side's sign: the leg already swinging, not the one that pushes off. */
  #lead = 1;
  /** How far the head is turned towards the view. */
  readonly #glance = new Spring();
  #fallSpeed = 0;
  /** How far through a jump the body is by its speed upwards: 0 at take-off, a half at the top, 1 back down. */
  #flight = 0;
  #lastY = 0;
  readonly #dip = new Spring();
  readonly #lower = new Spring();
  #time = 0;
  #blinkAt = 2.5;
  #seed = 1;
  readonly #tail = { pitch: new Spring(), roll: new Spring() };
  readonly #pack = new Spring();
  /** How far the body is into a crouch, and the trunk into speeding up (+) or slowing down (−). */
  #crouch = 0;
  /** The crouch the player was in at the last update. */
  #asked = 0;
  readonly #push = new Spring();
  /** The traverse the limbs were in last, how far the body is into its pose, and how far each hand is. */
  #over: Traverse | undefined;
  readonly #mounted = new Spring();
  readonly #grip = [0, 0];
  /** Where each hand holds the obstacle, or last did, in the figure's frame. */
  readonly #holds = [new Vector3(), new Vector3()] as const;
  #started = false;
  #turning = false;
  #moving = false;
  /** How far the body is from done turning to the way it goes, 0 to 1. */
  #round = 0;
  #wasMoving = false;

  /** `idles` false stops the breathing and blinking, for visitors who prefer reduced motion. */
  constructor(rig: Rig, group: Object3D, probe: Probe, idles = true) {
    this.#idles = idles;
    this.#rig = rig;
    this.#group = group;
    this.#probe = probe;
    this.#scale = group.scale.x;
    for (const [name, bone] of rig.bones) {
      const parent = bone.parent;
      const base = (parent !== null && this.#restAt.get(parent.name as BoneName)) || new Vector3();
      this.#restAt.set(name, base.clone().add(rig.rest.get(name) ?? new Vector3()));
    }
    this.#feet = SIDES.map((side) => ({
      side,
      plant: new Vector3(),
      normal: UP.clone(),
      lift: new Vector3(),
      from: new Vector3(),
      target: new Vector3(),
      targetNormal: UP.clone(),
      yaw: 0,
      yawFrom: 0,
      strike: 0,
      pitch: 0,
      swing: -1,
      swingTime: 0.3,
      ankle: new Vector3(),
    }));
  }

  /** Where `bone` rests in the rig's frame (1.75 m tall, facing +Z). */
  rest(bone: BoneName): Vector3 {
    return this.#restAt.get(bone) ?? new Vector3();
  }

  /** The avatar's facing in world radians about +Y (0 faces +Z, south). */
  get facing(): number {
    return this.#facing;
  }

  /** The feet's state, for tests: where each ankle is drawn and whether it is down. */
  get feet(): readonly { readonly ankle: Vector3; readonly down: boolean }[] {
    return this.#feet.map((f) => ({ ankle: f.ankle, down: f.swing < 0 && this.#airborne === 0 }));
  }

  /** Puts the avatar standing at `m` with its feet set, as after a teleport. */
  reset(m: Motion): void {
    this.#facing = wrap(m.yaw + Math.PI);
    this.#root.copy(m.feet);
    this.#rootY.value = m.feet.y;
    this.#rootY.velocity = 0;
    this.#stairs = 0;
    this.#last.copy(m.feet);
    this.#lastY = m.feet.y;
    this.#velocity.set(0, 0, 0);
    this.#speed = 0;
    this.#airborne = m.grounded ? 0 : 1;
    this.#crouch = m.crouch ?? 0;
    this.#asked = this.#crouch;
    this.#over = undefined;
    this.#mounted.value = 0;
    this.#mounted.velocity = 0;
    this.#push.value = 0;
    this.#push.velocity = 0;
    this.#grip.fill(0);
    for (const f of this.#feet) {
      this.#restSpot(f, f.plant);
      this.#ground(f.plant, f.normal);
      f.yaw = this.#facing;
      f.ankle.copy(f.plant);
      f.swing = -1;
    }
    this.#started = true;
  }

  update(m: Motion, elapsed: number): void {
    if (!this.#started || m.feet.distanceTo(this.#last) > 3) this.reset(m);
    const dt = clamp(elapsed, 0, MAX_STEP_S);
    if (this.#idles) this.#time += dt;
    // Legs reaching down out of a tuck lower the feet but not the body.
    const crouch = m.crouch ?? 0;
    const reached = m.grounded ? 0 : Math.max(0, this.#asked - crouch);
    const longer = reached * (1 - CROUCHED) * REFERENCE_HEIGHT_M * this.#scale;
    this.#asked = crouch;
    const climb = dt > 0 ? (m.feet.y - this.#lastY + longer) / dt : 0;
    let going = 0;
    if (dt > 0) {
      const v = m.feet.clone().sub(this.#last).divideScalar(dt).setY(0);
      going = v.length();
      const was = this.#velocity.clone();
      // A wall stops the player within one step: eased like a turn, the feet would still reach out ahead of a body that
      // no longer comes after them.
      this.#velocity.lerp(v, damp(going > MOVING_MPS ? 14 : 45, dt));
      const ahead = new Vector3(Math.sin(this.#facing), 0, Math.cos(this.#facing));
      const gain = m.grounded ? this.#velocity.clone().sub(was).dot(ahead) / dt : 0;
      this.#push.step(clamp(gain * PUSH_LEAN, -MAX_PUSH, MAX_PUSH), 14, dt);
    }
    this.#last.copy(m.feet);
    this.#lastY = m.feet.y;
    this.#speed = this.#velocity.length();
    // Turning straight back, the smoothed velocity passes through nothing on its way: that is not a stop.
    this.#wasMoving = this.#moving;
    this.#moving = Math.max(this.#speed, going) > MOVING_MPS;
    const moving = this.#moving;

    const before = this.#facing;
    const look = wrap(m.yaw + Math.PI);
    const over = m.traverse;
    // A low step up takes no squat.
    const deep = over?.kind === "climb" ? clamp((over.grip[1] - over.from[1]) / 1.1, 0, 1) : 1;
    // In the air the feet move with the crouch, so the body must too, at once.
    this.#crouch = lerp(
      this.#crouch,
      crouch * deep,
      over ? damp(16, dt) : m.grounded ? damp(28, dt) : 1,
    );
    this.#mounted.step(over?.kind === "vault" ? 1 : 0, over ? 22 : 10, dt);
    if (over !== undefined) {
      const turn = wrap(Math.atan2(over.dir[0], over.dir[1]) - this.#facing);
      this.#facing = wrap(this.#facing + turn * damp(14, dt));
    } else if (moving) {
      this.#turning = false;
      const turn = wrap(Math.atan2(this.#velocity.x, this.#velocity.z) - this.#facing);
      const max = 9 * dt;
      this.#facing = wrap(this.#facing + clamp(turn * damp(10, dt), -max, max));
    } else {
      // Standing, the body follows the view only once the head can turn no further.
      const turn = wrap(look - this.#facing);
      if (Math.abs(turn) > LOOK_LIMIT) this.#turning = true;
      if (this.#turning) {
        const max = 4 * dt;
        this.#facing = wrap(this.#facing + clamp(turn * damp(8, dt), -max, max));
        if (Math.abs(turn) < 0.05) this.#turning = false;
      }
    }
    // From the moment the way it goes changes until the body has come round to it.
    const askew = moving
      ? Math.abs(wrap(Math.atan2(this.#velocity.x, this.#velocity.z) - this.#facing))
      : 0;
    this.#round = Math.min(1, Math.max(askew / ASKEW, Math.abs(this.#yawRate) / 4));
    this.#yawRate = dt > 0 ? lerp(this.#yawRate, wrap(this.#facing - before) / dt, damp(8, dt)) : 0;

    this.#root.x = m.feet.x;
    this.#root.z = m.feet.z;
    if (m.grounded) {
      // A slope carries the body along with it. A stair arrives whole in one simulation step: the body follows the
      // average climb instead, a little behind the feet at the first step and level with them after that.
      const under = this.#probe(
        m.feet.x,
        m.feet.z,
        m.feet.y + 0.3 * this.#scale,
        0.6 * this.#scale,
      );
      const n = under?.normal ?? UP;
      const slope = n.y > 0.6 ? -(n.x * this.#velocity.x + n.z * this.#velocity.z) / n.y : 0;
      this.#rootY.value += slope * dt;
      this.#stairs = lerp(this.#stairs, climb - slope, damp(4, dt));
      this.#grade = moving ? (slope + this.#stairs) / Math.max(this.#speed, MOVING_MPS) : 0;
      this.#root.y = this.#rootY.step(m.feet.y + (2 / FOLLOW) * this.#stairs, FOLLOW, dt);
    } else {
      this.#root.y = m.feet.y;
      this.#rootY.value = m.feet.y;
      this.#rootY.velocity = climb;
      this.#stairs = 0;
      this.#fallSpeed = Math.max(this.#fallSpeed, -climb);
      this.#flight = clamp(
        0.5 - climb / (2 * JUMP_MPS),
        this.#airborne === 0 ? 0 : this.#flight,
        1,
      );
    }

    this.#gait = lerp(this.#gait, smoothstep(RUN_FROM_MPS, RUN_FULL_MPS, this.#speed), damp(8, dt));
    this.#swingAmp = lerp(this.#swingAmp, Math.min(1, this.#speed / 1.2), damp(6, dt));
    if (this.#over !== undefined && over === undefined) {
      // What follows starts from where the limbs are now: a fall like a jump's, or standing on the top.
      this.#airborne = 0;
      this.#fallSpeed = 0;
      if (m.grounded) this.#standFrom(this.#feet);
    }
    if (over !== undefined) this.#overFeet(over);
    else this.#stepFeet(m.grounded, dt);
    this.#over = over;
    this.#pose(m, dt);
    this.#group.position.copy(this.#root);
    this.#group.rotation.set(0, this.#facing, 0);
  }

  /** The ankle's spot when standing still: under its hip, at the side's width. */
  #restSpot(f: Foot, out: Vector3): Vector3 {
    const s = sign(f.side) * HIP_WIDTH * this.#scale;
    return out.set(
      this.#root.x + Math.cos(this.#facing) * s,
      this.#root.y,
      this.#root.z - Math.sin(this.#facing) * s,
    );
  }

  /** Sets `at` onto the ground under it, an ankle's height above, with `normal` the ground's. */
  #ground(at: Vector3, normal: Vector3): void {
    const hit = this.#probe(at.x, at.z, this.#root.y + 0.6 * this.#scale, 1.4 * this.#scale);
    if (hit === undefined) {
      at.y = this.#root.y + ANKLE * this.#scale;
      normal.copy(UP);
      return;
    }
    at.y = hit.y + (ANKLE / Math.max(hit.normal.y, 0.6)) * this.#scale;
    normal.copy(hit.normal);
    // Toes that would reach into the next stair or a kerb: the foot stands on it if its ball does, with the heel over
    // the edge, and otherwise lands that much shorter.
    const stairAt = (ahead: number): Footing | undefined => {
      const x = at.x + Math.sin(this.#facing) * ahead * this.#scale;
      const z = at.z + Math.cos(this.#facing) * ahead * this.#scale;
      const there = this.#probe(x, z, this.#root.y + 0.6 * this.#scale, 1.4 * this.#scale);
      const rise = (there?.y ?? hit.y) - hit.y;
      const stair = rise > 0.05 * this.#scale && rise < 0.35 * this.#scale;
      return stair && there !== undefined && there.normal.y > 0.98 ? there : undefined;
    };
    if (stairAt(BALL + TOES) === undefined) return;
    const stair = stairAt(BALL - 0.01);
    if (stair === undefined) {
      at.x -= Math.sin(this.#facing) * TOES * this.#scale;
      at.z -= Math.cos(this.#facing) * TOES * this.#scale;
      return;
    }
    at.y = stair.y + ANKLE * this.#scale;
    normal.copy(stair.normal);
  }

  #stepFeet(grounded: boolean, dt: number): void {
    const feet = this.#feet;
    const speed = this.#speed;
    // On a stair or a hill the steps are shorter and quicker.
    const hz = cycleHz(speed) * (1 + 0.8 * Math.min(0.6, Math.abs(this.#grade)));
    this.#hz = hz;
    const swingShare = lerp(0.4, 0.74, this.#gait);
    const swingTime = swingShare / hz;
    const stanceTime = (1 - swingShare) / hz;

    if (!grounded) {
      if (this.#airborne === 0) {
        const [l, r] = feet;
        if (l !== undefined && r !== undefined)
          this.#lead = sign(
            l.swing >= 0 === r.swing >= 0
              ? this.#along(l) > this.#along(r)
                ? "L"
                : "R"
              : l.swing >= 0
                ? "L"
                : "R",
          );
        for (const f of feet) f.from.copy(f.ankle).sub(this.#root);
      }
      this.#airborne = Math.min(1, this.#airborne + dt * 4);
      const tuck = smoothstep(0, 1, this.#airborne);
      const reach = smoothstep(0.6, 2.8, this.#fallSpeed);
      const lift = 0.3 * (1 - reach) + 0.02;
      const t = this.#flight;
      const off = smoothstep(0, 0.8, this.#airborne);
      for (const f of feet) {
        this.#restSpot(f, f.ankle);
        // Off a standing jump both legs tuck and reach down again. Off a run one knee drives up and that leg reaches
        // out to land, while the other pushes off, folds behind and comes through to where the next stride has it.
        const through = this.#raise(midSwing(swingShare)) / this.#scale;
        const leads = sign(f.side) === this.#lead;
        const ahead = leads ? sweep(0.24, 0.5, 0.44, t) : sweep(-0.5, -0.56, -0.24, t);
        const high = leads ? sweep(0.14, 0.32, 0, t) : sweep(0.08, 0.2, through, t);
        const out = ahead * this.#gait * this.#scale;
        f.ankle.x += Math.sin(this.#facing) * out;
        f.ankle.z += Math.cos(this.#facing) * out;
        f.ankle.y = this.#root.y + (ANKLE + lerp(lift * tuck, high, this.#gait)) * this.#scale;
        // From where the take-off left it, not at once from under the hip.
        f.ankle
          .sub(this.#root)
          .lerp(f.from, 1 - off)
          .add(this.#root);
        f.yaw = this.#facing;
        f.swing = -1;
        f.strike = 0;
        f.plant.copy(f.ankle);
      }
      return;
    }
    if (this.#airborne > 0) {
      // Landing: the feet go down where they are and the knees take the fall.
      this.#dip.velocity -= Math.min(4.5, this.#fallSpeed * lerp(1.2, 0.5, this.#gait));
      this.#airborne = 0;
      this.#fallSpeed = 0;
      const air = feet.map((f) => f.ankle.clone());
      for (const f of feet) {
        f.plant.copy(f.ankle);
        this.#ground(f.plant, f.normal);
        f.ankle.copy(f.plant);
        f.swing = -1;
      }
      if (this.#moving && swingShare > 0.5)
        this.#landRunning(swingShare, swingTime, stanceTime, air);
    }

    const moving = this.#moving;
    // Setting off from standing, the first foot leaves at once instead of a cycle later.
    if (moving && !this.#wasMoving) this.#phase = 1 - 1e-6;
    if (moving) {
      const before = this.#phase;
      this.#phase = (this.#phase + hz * dt) % 1;
      const now = this.#phase;
      const wrapped = now < before;
      feet.forEach((f, i) => {
        const at = i * 0.5;
        const crossed = wrapped ? before < at || now >= at : before < at && now >= at;
        const other = feet[1 - i];
        const free = other === undefined || other.swing < 0 || this.#gait > 0.5;
        if (!crossed || f.swing >= 0 || !free) return;
        // The foot behind steps. That is this one, unless the body has just turned back and left the other there.
        const swap = other !== undefined && other.swing < 0 && this.#along(other) < this.#along(f);
        this.#beginSwing(swap ? other : f, swingTime);
        if (swap) this.#phase = (now + 0.5) % 1;
      });
    }
    // A foot out of reach (a sudden start, a turn, a shove off a wall) steps at once, and the gait's clock moves to
    // its beat so the next steps follow on from it.
    const leg = (this.rest("thighL").y - this.rest("footL").y) * this.#scale;
    const hip = new Vector3();
    feet.forEach((f, i) => {
      if (f.swing >= 0) return;
      this.#restSpot(f, hip);
      hip.y = this.#root.y + this.rest("thighL").y * this.#scale;
      const gap = f.plant.clone().sub(hip);
      // Only a trailing foot can be too low: one ahead on a lower stair is where the body is going.
      const trailing = gap.x * this.#velocity.x + gap.z * this.#velocity.z < 0;
      // With both feet down and behind, the body would run on ahead of its legs: the further one steps, whatever the
      // clock says. In a steady gait a foot always lands in front before that.
      const other = feet[1 - i];
      const left =
        moving &&
        other !== undefined &&
        other.swing < 0 &&
        this.#along(other) < AHEAD_M * speed &&
        this.#along(f) <= this.#along(other);
      const far =
        left || Math.hypot(gap.x, gap.z) > 0.7 * leg || (trailing && gap.length() > 1.22 * leg);
      if (!far) return;
      this.#beginSwing(f, moving ? swingTime : 0.3);
      if (moving) this.#phase = i * 0.5;
    });
    // Standing, a foot away from its spot steps back under its hip, one foot at a time.
    if (!moving && feet.every((f) => f.swing < 0)) {
      const spot = new Vector3();
      const off = feet.map((f) => {
        this.#restSpot(f, spot);
        return Math.hypot(f.plant.x - spot.x, f.plant.z - spot.z);
      });
      const k = (off[0] ?? 0) >= (off[1] ?? 0) ? 0 : 1;
      const f = feet[k];
      if (f !== undefined && (off[k] ?? 0) > 0.06 * this.#scale) this.#beginSwing(f, 0.3);
    }

    // Turning round at a walk, the steps are quick: the body is already leaving the foot it stands on.
    const hurry = 1 + 4 * this.#round * (1 - this.#gait);
    for (const f of feet) {
      if (f.swing < 0) {
        if (moving) this.#pivot(f);
        f.ankle.copy(f.plant);
        f.strike = Math.max(0, f.strike - dt / STRIKE_S);
        continue;
      }
      f.swingTime = moving ? swingTime : Math.min(f.swingTime, 0.3);
      f.swing = Math.min(1, f.swing + (dt * hurry) / f.swingTime);
      // Past this much of its swing a foot is committed: a foothold that changed to the next stair as it landed would
      // leave the hips no time to follow. While the body turns the foot goes on aiming, or it would land where the
      // body was going before, across the other leg.
      if (!moving || f.swing < COMMIT || this.#round > TURNING)
        this.#aim(f, (1 - f.swing) * f.swingTime, stanceTime, moving);
      const t = f.swing;
      const ease = t * t * (3 - 2 * t);
      f.ankle.lerpVectors(f.lift, f.target, ease);
      f.yaw = f.yawFrom + wrap(this.#facing - f.yawFrom) * ease;
      if (moving && this.#gait > 0) {
        const ahead = (1 - t) * f.swingTime;
        const x =
          this.#root.x + lerp(f.from.x, f.target.x - this.#velocity.x * ahead - this.#root.x, ease);
        const z =
          this.#root.z + lerp(f.from.z, f.target.z - this.#velocity.z * ahead - this.#root.z, ease);
        f.ankle.x = lerp(f.ankle.x, x, this.#gait);
        f.ankle.z = lerp(f.ankle.z, z, this.#gait);
      }
      const rise = Math.max(0, f.target.y - f.lift.y);
      f.ankle.y += this.#raise(t) + rise * Math.sin(Math.PI * Math.min(1, t * 1.6)) * 0.4;
      if (f.swing >= 1) {
        f.swing = -1;
        f.strike = moving ? 1 : 0;
        f.plant.copy(f.target);
        f.normal.copy(f.targetNormal);
        f.ankle.copy(f.plant);
      }
    }
  }

  /**
   * Off a jump at a run only the front foot lands. The other is by then as far through its swing as in any stride, and
   * goes on from where it was in the `air`: set down too, both would be left behind and drag the body to its knees.
   */
  #landRunning(share: number, time: number, stance: number, air: readonly Vector3[]): void {
    const [a, b] = this.#feet;
    if (a === undefined || b === undefined) return;
    const i = this.#along(a) < this.#along(b) ? 0 : 1;
    const [f, from] = [i === 0 ? a : b, air[i]];
    if (from === undefined) return;
    this.#beginSwing(f, time);
    f.swing = midSwing(share);
    this.#phase = i * 0.5 + share - 0.5;
    const ahead = (1 - f.swing) * time;
    this.#aim(f, ahead, stance, true);
    const ease = f.swing ** 2 * (3 - 2 * f.swing);
    const start = (now: number, end: number) => (now - ease * end) / (1 - ease);
    f.from.x = start(from.x - this.#root.x, f.target.x - this.#velocity.x * ahead - this.#root.x);
    f.from.z = start(from.z - this.#root.z, f.target.z - this.#velocity.z * ahead - this.#root.z);
  }

  /** Sets the feet down on the ground under where they are now. */
  #standFrom(feet: readonly Foot[]): void {
    for (const f of feet) {
      f.plant.copy(f.ankle);
      this.#ground(f.plant, f.normal);
      f.ankle.copy(f.plant);
      f.swing = -1;
      f.strike = 0;
    }
  }

  /**
   * The feet in a vault or a climb. Up a climb the leading foot rises in front of the obstacle, then steps onto its
   * top and stays there while the body comes over it and the other foot follows. In a vault both legs are drawn up and
   * pass over beside the hand that holds. No foot goes in over the obstacle before it is above its top.
   */
  #overFeet(over: Traverse): void {
    const [l, r] = this.#feet;
    if (l === undefined || r === undefined) return;
    if (this.#over === undefined) {
      // The leg already swinging goes first, off the one that stands.
      this.#lead = sign(l.ankle.y > r.ankle.y ? "L" : "R");
      for (const f of this.#feet) f.from.copy(f.ankle);
    }
    const s = this.#scale;
    const u = clamp(over.time / over.rise_s, 0, 1);
    const v = clamp((over.time - over.rise_s) / over.over_s, 0, 1);
    const way = new Vector3(over.dir[0], 0, over.dir[1]);
    const right = new Vector3(-way.z, 0, way.x);
    const [gx, top, gz] = over.grip;
    for (const f of this.#feet) {
      const leads = sign(f.side) === this.#lead;
      // Rightward on the page's axes is the left side's negative: the rig's left is +X as it faces +Z.
      const side = -sign(f.side) * HIP_WIDTH * s;
      const at = f.ankle;
      const down = f.from.y;
      if (over.kind === "climb") {
        const goal = new Vector3(gx, top + ANKLE * s, gz).addScaledVector(right, side);
        const start = f.from.clone();
        if (leads) {
          goal.addScaledVector(way, 0.14 * s);
          const up = smoothstep(0.05, 0.72, u);
          // In front of the face until it is over the top.
          const before = goal.clone().addScaledVector(way, -0.45 * s);
          at.lerpVectors(start, before, smoothstep(0, 0.65, u));
          at.lerp(goal, smoothstep(0.5, 1, u));
          at.y = lerp(down, goal.y + 0.1 * s * (1 - smoothstep(0.8, 1, u)), up);
        } else {
          const end = new Vector3(...over.to)
            .addScaledVector(right, side)
            .addScaledVector(way, -0.02 * s);
          // Pushes off the ground, hangs in front of the face, and is drawn up over the edge.
          const hang = Math.max(down, this.#root.y - 0.24 * s + ANKLE * s);
          const lifted = lerp(hang, top + (ANKLE + 0.13) * s, smoothstep(0, 0.5, v));
          at.lerpVectors(start, end, smoothstep(0.4, 1, v));
          at.y = lerp(lifted, top + ANKLE * s, smoothstep(0.75, 1, v));
        }
      } else {
        const out = leads ? sweep(0.08, 0.34, 0.42, v) : sweep(-0.3, -0.12, 0.2, v);
        const aside = this.#lead * 0.17 * Math.sin(Math.PI * clamp(0.35 * u + 0.65 * v, 0, 1));
        const goal = this.#root
          .clone()
          .addScaledVector(right, side - aside * s)
          .addScaledVector(way, Math.min(out, u < 1 ? 0.08 : 1) * s);
        goal.y = this.#root.y + (ANKLE + (leads ? 0.1 : 0.05)) * s;
        at.copy(f.from).lerp(goal, smoothstep(leads ? 0 : 0.25, leads ? 0.7 : 1, u));
      }
      f.yaw = this.#facing;
      f.swing = -1;
      f.strike = 0;
      f.plant.copy(at);
      f.normal.copy(UP);
    }
    this.#airborne = 1;
    this.#flight = 0.5;
  }

  /** Where a hand holds the obstacle in the rig's frame, and how firmly, 0 to 1. */
  #hold(side: Side, over: Traverse | undefined): { at: Vector3; share: number } {
    const at = this.#holds[side === "L" ? 0 : 1];
    if (over === undefined) return { at, share: 0 };
    const u = clamp(over.time / over.rise_s, 0, 1);
    const v = clamp((over.time - over.rise_s) / over.over_s, 0, 1);
    const vaults = over.kind === "vault";
    const k = -sign(side);
    at.set(...over.grip);
    at.x += -over.dir[1] * k * 0.22 * this.#scale + over.dir[0] * 0.07;
    at.z += over.dir[0] * k * 0.22 * this.#scale + over.dir[1] * 0.07;
    at.y += 0.03 * this.#scale;
    at.sub(this.#root).applyAxisAngle(UP, -this.#facing).divideScalar(this.#scale);
    if (over.grip[1] - over.from[1] < HANDS_FROM_M) return { at, share: 0 };
    if (vaults && sign(side) === this.#lead) return { at, share: 0 };
    const on = smoothstep(vaults ? 0.25 : 0.1, vaults ? 0.7 : 0.45, u);
    const off = vaults ? smoothstep(0.35, 1, v) : smoothstep(0.2, 0.6, v);
    return { at, share: on * (1 - off) };
  }

  /** How far a foot stands ahead of the body, the way it is going, times the speed. */
  #along(f: Foot): number {
    const v = this.#velocity;
    return (f.plant.x - this.#root.x) * v.x + (f.plant.z - this.#root.z) * v.z;
  }

  /** Turns a standing foot on its ball, which stays put, once the body has turned further than its leg can twist. */
  #pivot(f: Foot): void {
    const twist = wrap(f.yaw - this.#facing);
    if (Math.abs(twist) <= TWIST) return;
    const yaw = this.#facing + Math.sign(twist) * TWIST;
    f.plant.x += (Math.sin(f.yaw) - Math.sin(yaw)) * BALL * this.#scale;
    f.plant.z += (Math.cos(f.yaw) - Math.cos(yaw)) * BALL * this.#scale;
    f.yaw = yaw;
  }

  /** The direction of the toes in the rig's frame, no further from the body's than an ankle and hip can turn. */
  #toes(f: Foot): Vector3 {
    return Z.clone().applyAxisAngle(UP, clamp(wrap(f.yaw - this.#facing), -TWIST, TWIST));
  }

  #beginSwing(f: Foot, time: number): void {
    f.swing = 0;
    f.swingTime = time;
    f.lift.copy(f.plant);
    f.yawFrom = f.yaw;
    f.from.copy(f.plant).sub(this.#root);
  }

  /**
   * How high a foot is carried at `t` of its swing: a walking foot skims the ground; a running heel is drawn up behind
   * before the knee drives through.
   */
  #raise(t: number): number {
    const skim = Math.sin(Math.PI * t) * 0.05 * Math.min(1, 0.5 + this.#speed / 2);
    const recover = Math.sin(Math.PI * t ** 0.7) ** 1.5 * 0.36;
    return lerp(skim, recover, this.#gait) * this.#scale;
  }

  /** Where a swinging foot lands: under where its hip will be halfway through the stance that follows. */
  #aim(f: Foot, left: number, stance: number, moving: boolean): void {
    this.#restSpot(f, f.target);
    if (moving) {
      // Going down, the leading foot lands nearer: reaching far ahead would drop the hips to it every step.
      const near = 1 - clamp(-this.#grade, 0, 0.8);
      const lead = lerp(LEAD, RUN_LEAD, this.#gait) * near;
      f.target.addScaledVector(this.#velocity, left + stance * lead);
    }
    this.#ground(f.target, f.targetNormal);
  }

  #pose(m: Motion, dt: number): void {
    const bone = (name: BoneName) => this.#rig.bones.get(name);
    const s = this.#scale;
    const toRig = (world: Vector3) =>
      world.clone().sub(this.#root).applyAxisAngle(UP, -this.#facing).divideScalar(s);
    const gait = this.#gait;
    const amp = this.#swingAmp;
    this.#beat += this.#hz * (this.#moving ? dt : 0);
    this.#beat += wrap((this.#phase - this.#beat) * Math.PI * 2) * damp(8, dt) * (0.5 / Math.PI);
    const cycle = this.#beat * Math.PI * 2;
    const flying = this.#over?.kind === "climb" ? 0 : this.#airborne;
    this.#aloft = lerp(this.#aloft, smoothstep(0, 1, flying), damp(16, dt));
    this.#falling = lerp(this.#falling, smoothstep(0.3, 2.8, this.#fallSpeed), damp(12, dt));
    const airborne = this.#aloft;

    // Heels lift as each foot falls behind its hip, pivoting on the ball of the foot.
    const ankles = this.#feet.map((f) => {
      const a = toRig(f.ankle);
      const hip = this.rest(`thigh${f.side}`);
      let pitch = 0;
      if (f.swing < 0 && f.strike > 0) pitch = -TOES_UP * f.strike * amp;
      else if (this.#airborne > 0) {
        const leads = sign(f.side) === this.#lead;
        const toes = leads ? sweep(0.7, 0.3, -0.1, this.#flight) : sweep(1, 0.9, 0.4, this.#flight);
        pitch = lerp(f.pitch, lerp(0.35 * (1 - this.#flight), toes, gait), damp(18, dt));
      } else if (f.swing < 0)
        pitch = smoothstep(0.12, 0.5, hip.z - a.z) * lerp(0.85, 1.0, gait) * amp;
      else if (f.swing >= 0)
        pitch =
          f.swing < 0.45
            ? lerp(0.5, 1.3, gait) * (1 - f.swing / 0.45) * amp
            : -TOES_UP * smoothstep(0.6, 0.95, f.swing) * amp;
      f.pitch = pitch;
      this.#roll(f, a, pitch);
      return { a, pitch };
    });

    const hipRest = this.rest("hips");
    const bob = amp * lerp(0.012, 0.035, gait) * Math.cos(2 * cycle - 0.8);
    const squat = this.#crouch;
    const mounted = this.#mounted.value;
    const crouch = amp * lerp(0.004, 0.01, gait) + squat * SQUAT + mounted * VAULT_DROP;
    const dip = this.#dip.step(0, 11, dt);
    const legLength = 0.985 * (this.rest("thighL").y - this.rest("footL").y);
    let needed = 0;
    // A planted foot holds the hips down; one about to land draws them to where they must be when it does, or it
    // would touch down out of reach.
    ankles.forEach(({ a }, i) => {
      const f = this.#feet[i];
      if (f === undefined) return;
      const landing = f.swing < 0 ? 1 : smoothstep(0.45, 0.95, f.swing);
      if (landing === 0) return;
      const left = f.swing < 0 ? 0 : (1 - f.swing) * f.swingTime;
      const at = f.swing < 0 ? a : toRig(f.target.clone().addScaledVector(this.#velocity, -left));
      // By then the body will have climbed or come down by this much itself.
      if (left > 0) at.y -= (this.#grade * this.#speed * left) / s;
      const hip = this.rest(`thigh${f.side}`);
      const across = Math.hypot(at.x - hip.x, at.z - hip.z);
      const dy = Math.sqrt(Math.max(0, legLength * legLength - across * across));
      needed = Math.max(needed, landing * (hip.y - crouch - (at.y + dy)));
    });
    const most = Math.min(MAX_DROP, lerp(LEVEL_DROP, 0.05, gait) + 0.6 * Math.abs(this.#grade));
    const lower = this.#lower.step(clamp(needed, 0, most), 20, dt);
    const hipsAt = new Vector3(
      0,
      hipRest.y + bob - crouch - lower + dip + airborne * 0.02,
      hipRest.z - squat * SIT_BACK,
    );

    // How far the left foot is ahead of the right, −1 to 1: the pelvis and arms follow the feet, so they never drift
    // out of step with them.
    const split = clamp(((ankles[0]?.a.z ?? 0) - (ankles[1]?.a.z ?? 0)) / 0.8, -1, 1);
    const sway = -amp * lerp(0.09, 0.14, gait) * split;
    const lean =
      lerp(0.03, 0.27, gait) * amp +
      airborne * lerp(0.1, sweep(-0.1, -0.02, 0.1, this.#flight), gait) -
      dip * 1.6 +
      this.#push.value +
      squat * STOOP +
      mounted * VAULT_LEAN;
    // A runner banks into a turn; a walker turns round upright.
    const bank = lerp(0.04, 0.2, gait);
    const roll =
      clamp(-this.#yawRate * this.#speed * 0.035, -bank, bank) + mounted * this.#lead * VAULT_ROLL;
    const hipsQ = new Quaternion()
      .setFromAxisAngle(UP, sway)
      .multiply(
        new Quaternion().setFromAxisAngle(Z, roll * 0.5 + amp * 0.03 * Math.cos(cycle - 1.2)),
      );
    const hips = bone("hips");
    if (hips !== undefined) {
      hips.position.copy(hipsAt);
      hips.quaternion.copy(hipsQ);
    }

    const breath = Math.sin(this.#time * 1.6) * 0.012;
    const spineQ = yxz(lean * 0.55, -sway * 0.6, roll * 0.4);
    const chestQ = yxz(lean * 0.45 + breath, -sway * 0.7, roll * 0.3);
    bone("spine")?.quaternion.copy(spineQ);
    bone("chest")?.quaternion.copy(chestQ);
    const chestWorld = hipsQ.clone().multiply(spineQ).multiply(chestQ);

    // On the move the head follows the view only while that is roughly ahead: running towards the camera, it faces
    // the way the feet go.
    const view = wrap(m.yaw + Math.PI - this.#facing);
    const heed = this.#speed > MOVING_MPS ? 1 - smoothstep(0.7, 1.5, Math.abs(view)) : 1;
    const lookYaw = this.#glance.step(clamp(view, -LOOK_LIMIT, LOOK_LIMIT) * heed, 9, dt);
    const lookPitch = clamp(-m.pitch * 0.7, -0.6, 0.5);
    const upright = lean + breath;
    bone("neck")?.quaternion.copy(
      yxz(lookPitch * 0.4 - upright * 0.5, lookYaw * 0.4 + sway * 0.6, -roll * 0.3),
    );
    bone("head")?.quaternion.copy(
      yxz(lookPitch * 0.6 - upright * 0.5, lookYaw * 0.6 + sway * 0.4, -roll * 0.4),
    );

    SIDES.forEach((side, i) => {
      const foot = ankles[i];
      const f = this.#feet[i];
      if (foot === undefined || f === undefined) return;
      const hip = this.rest(`thigh${side}`).clone().sub(hipRest).applyQuaternion(hipsQ).add(hipsAt);
      // A leg too short for its foothold lifts the heel further, so the ball stays on the ground to the last.
      while (
        f.swing < 0 &&
        f.strike === 0 &&
        foot.pitch < MAX_ROLL &&
        foot.a.distanceTo(hip) > legLength + SLACK
      ) {
        foot.pitch += 0.02;
        this.#roll(f, foot.a.copy(toRig(f.ankle)), foot.pitch);
      }
      const ground = f.swing < 0 ? f.normal : f.targetNormal;
      this.#leg(side, hip, foot.a, foot.pitch, hipsQ, ground, this.#toes(f));
    });

    SIDES.forEach((side, i) => {
      const k = sign(side);
      const swing =
        -k * amp * lerp(0.5, 0.8, gait) * split * (1 - 0.35 * this.#falling) +
        airborne * lerp(0.5, sweep(0.3, 0.35, 0, this.#flight), gait) +
        // Arms hang from a stooped trunk, and a crouch carries them in front.
        squat * (STOOP + 0.25);
      const abduct = 0.17 + gait * 0.05 + airborne * 0.2 + this.#falling * 0.2;
      const bent = airborne * 0.65 * (1 - gait);
      const elbow =
        lerp(0.22, 1.5, gait * amp) + Math.max(0, swing) * 0.2 + breath + bent + squat * 0.55;
      // Hands grasp and let go over a few frames, also when a vault ends early.
      const { at, share } = this.#hold(side, this.#over);
      this.#grip[i] = lerp(this.#grip[i] ?? 0, share, damp(30, dt));
      const shoulder = hipsAt.clone();
      const turn = hipsQ.clone();
      for (const [name, q] of [
        ["spine", spineQ],
        ["chest", chestQ],
      ] as const) {
        shoulder.add((this.#rig.rest.get(name) ?? new Vector3()).clone().applyQuaternion(turn));
        turn.multiply(q);
      }
      shoulder.add(this.rest(`arm${side}`).clone().sub(this.rest("chest")).applyQuaternion(turn));
      const holds = { from: shoulder, at, share: this.#grip[i] ?? 0 };
      this.#arm(side, k, swing, abduct, elbow, chestWorld, holds);
    });

    const lid = this.#blink();
    for (const side of SIDES) bone(`lid${side}`)?.quaternion.setFromAxisAngle(X, lid);

    // The ponytail and the pack lag behind the body.
    const forward = this.#velocity.clone().applyAxisAngle(UP, -this.#facing);
    const tp = this.#tail.pitch.step(Math.min(0.5, forward.z * 0.08) + bob * 6, 9, dt);
    const tr = this.#tail.roll.step(clamp(this.#yawRate * 0.12 + sway * 0.8, -0.4, 0.4), 8, dt);
    for (const [name, w] of [
      ["tail0", 0.5],
      ["tail1", 0.8],
      ["tail2", 1],
    ] as const)
      bone(name)?.quaternion.copy(yxz(-tp * w, 0, tr * w));
    const pack = this.#pack.step(-bob * 0.5, 14, dt);
    const packBone = bone("pack");
    if (packBone !== undefined) {
      packBone.position.copy(this.#rig.rest.get("pack") ?? new Vector3());
      packBone.position.y += pack;
      packBone.quaternion.setFromAxisAngle(X, -lean * 0.3 - pack * 2);
    }
  }

  /** Moves the ankle `a` (rig frame) to where it is once the foot has rolled `pitch` radians onto its ball, or back onto its heel. */
  #roll(f: Foot, a: Vector3, pitch: number): void {
    if (pitch === 0) return;
    const up = (f.swing < 0 ? f.normal : f.targetNormal).clone().applyAxisAngle(UP, -this.#facing);
    const along = this.#toes(f);
    along.addScaledVector(up, -along.dot(up)).normalize();
    if (pitch < 0) {
      a.addScaledVector(up, -HEEL * Math.sin(pitch) - ANKLE * (1 - Math.cos(pitch)));
      a.addScaledVector(along, HEEL * (Math.cos(pitch) - 1) + ANKLE * Math.sin(pitch));
      return;
    }
    a.addScaledVector(up, BALL * Math.sin(pitch) - BALL_DROP * (1 - Math.cos(pitch)));
    a.addScaledVector(along, BALL * (1 - Math.cos(pitch)) + BALL_DROP * Math.sin(pitch));
  }

  #leg(
    side: Side,
    hip: Vector3,
    ankle: Vector3,
    pitch: number,
    hipsQ: Quaternion,
    ground: Vector3,
    along: Vector3,
  ): void {
    const bones = this.#rig.bones;
    const thigh = bones.get(`thigh${side}`);
    const shin = bones.get(`shin${side}`);
    const foot = bones.get(`foot${side}`);
    const toes = bones.get(`toes${side}`);
    if (thigh === undefined || shin === undefined || foot === undefined || toes === undefined)
      return;
    const restHip = this.rest(`thigh${side}`);
    const restKnee = this.rest(`shin${side}`);
    const restAnkle = this.rest(`foot${side}`);
    const l1 = restKnee.distanceTo(restHip);
    const l2 = restAnkle.distanceTo(restKnee);
    const reach = ankle.clone().sub(hip);
    // A heel comes no closer to its hip than a folded leg lets it: it hangs lower instead.
    const across = Math.hypot(reach.x, reach.z);
    if (across < FOLDED) reach.y = Math.min(reach.y, -Math.sqrt(FOLDED ** 2 - across ** 2));
    const d = clamp(reach.length(), 0.05, (l1 + l2) * 0.9995);
    const dir = reach.normalize();
    // The knee points ahead under a hanging leg, and turns with the leg: projected across it instead, a heel drawn up
    // level behind the hip would leave no way ahead, and the knee would swing out sideways.
    const hang = new Vector3(0, -1, 0).applyQuaternion(hipsQ);
    const pole = new Vector3(sign(side) * 0.08, 0, 1)
      .normalize()
      .applyQuaternion(hipsQ)
      .applyQuaternion(new Quaternion().setFromUnitVectors(hang, dir));
    const a = Math.acos(clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
    const knee = hip
      .clone()
      .addScaledVector(dir, Math.cos(a) * l1)
      .addScaledVector(pole, Math.sin(a) * l1);
    const end = hip.clone().addScaledVector(dir, d);
    const thighQ = frameTo(restKnee.clone().sub(restHip), Z, knee.clone().sub(hip), pole);
    const shinQ = frameTo(restAnkle.clone().sub(restKnee), Z, end.sub(knee), pole);
    // The foot lies on the ground's slope and rolls off its toes as it pushes away.
    const up = ground.clone().applyAxisAngle(UP, -this.#facing);
    const footQ = frameTo(UP, Z, up, along).multiply(new Quaternion().setFromAxisAngle(X, pitch));
    thigh.quaternion.copy(hipsQ.clone().invert().multiply(thighQ));
    shin.quaternion.copy(thighQ.clone().invert().multiply(shinQ));
    foot.quaternion.copy(shinQ.clone().invert().multiply(footQ));
    toes.quaternion.setFromAxisAngle(X, -Math.max(0, pitch));
  }

  #arm(
    side: Side,
    k: number,
    swing: number,
    abduct: number,
    elbow: number,
    chest: Quaternion,
    holds: { readonly from: Vector3; readonly at: Vector3; readonly share: number },
  ): void {
    const bones = this.#rig.bones;
    const upper = bones.get(`arm${side}`);
    const fore = bones.get(`fore${side}`);
    const hand = bones.get(`hand${side}`);
    if (upper === undefined || fore === undefined || hand === undefined) return;
    const restShoulder = this.rest(`arm${side}`);
    const restElbow = this.rest(`fore${side}`);
    const restWrist = this.rest(`hand${side}`);
    const upperDir = new Vector3(0, -1, 0)
      .applyAxisAngle(Z, k * abduct)
      .applyAxisAngle(X, -swing)
      .applyQuaternion(chest);
    const bend = Z.clone().applyAxisAngle(X, -swing).applyQuaternion(chest);
    if (holds.share > 0.001) {
      const l1 = restElbow.distanceTo(restShoulder);
      const l2 = restWrist.distanceTo(restElbow);
      const way = holds.at.clone().sub(holds.from);
      const d = clamp(way.length(), 0.12, (l1 + l2) * 0.998);
      way.normalize();
      // The elbow of an arm that bears weight points out and back.
      const out = new Vector3(k * 0.8, 0.1, -0.7);
      out.addScaledVector(way, -out.dot(way)).normalize();
      const a = Math.acos(clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
      const b = Math.acos(clamp((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1, 1));
      const held = way.clone().multiplyScalar(Math.cos(a)).addScaledVector(out, Math.sin(a));
      upperDir.lerp(held, holds.share).normalize();
      bend.lerp(out.negate(), holds.share);
      elbow = lerp(elbow, Math.PI - b, holds.share);
    }
    const pole = bend.addScaledVector(upperDir, -bend.dot(upperDir)).normalize();
    const foreDir = upperDir
      .clone()
      .multiplyScalar(Math.cos(elbow))
      .addScaledVector(pole, Math.sin(elbow));
    // In the A-pose the palm faces down and in; hanging, it faces the thigh.
    const upperQ = frameTo(restElbow.clone().sub(restShoulder), Z, upperDir, pole);
    // The thumb's side of the forearm: forward as the arm hangs, up as the elbow closes, and a little inward.
    const forePole = pole
      .clone()
      .multiplyScalar(Math.cos(elbow))
      .addScaledVector(upperDir, -Math.sin(elbow))
      .addScaledVector(new Vector3(-k, 0, 0).applyQuaternion(chest), 0.25);
    const foreQ = frameTo(restWrist.clone().sub(restElbow), Z, foreDir, forePole);
    const clav = bones.get(`clav${side}`);
    // Hanging arms let the shoulders down from where the modelling pose holds them.
    clav?.quaternion.setFromAxisAngle(Z, -k * SHOULDER_DROP);
    const clavWorld = chest.clone().multiply(clav?.quaternion ?? new Quaternion());
    upper.quaternion.copy(clavWorld.invert().multiply(upperQ));
    fore.quaternion.copy(upperQ.clone().invert().multiply(foreQ));
    hand.quaternion.setFromAxisAngle(Z, k * lerp(-0.06, 0.28, this.#gait));
    bones.get(`fingers${side}`)?.quaternion.setFromAxisAngle(Z, -k * lerp(0.3, 1.25, this.#gait));
  }

  /** The lids' closing angle now, radians: a blink every 2 to 6 seconds, now and then two close together. */
  #blink(): number {
    const t = this.#time - this.#blinkAt;
    if (t > 0.5) {
      this.#seed = (this.#seed * 16807) % 2147483647;
      const r = this.#seed / 2147483647;
      this.#blinkAt = this.#time + (r > 0.85 ? 0.3 : 2 + r * 4);
    }
    if (t < 0 || t > 0.16) return 0;
    return 0.85 * Math.sin((t / 0.16) * Math.PI);
  }
}
