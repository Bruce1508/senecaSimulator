import { Color, type MeshStandardMaterial, type WebGLProgramParametersWithUniforms } from "three";
import { type Appearance, type Category, swatch } from "./appearance";
import {
  EYE_RADIUS,
  eyeCentre,
  faceLines,
  hairline,
  proportions,
  SIDES,
  sign,
  smoothstep,
} from "./body";
import { FACE } from "./pieces";

/**
 * The avatar's drawn textures: the face's features, the irises, the strands of the hair and the top's print. Each is
 * drawn here for the look, so there are no image files, and the lines come from the same functions as the sculpt.
 */

/** A swatch's colour; `parse` admits only listed ids, so a miss is a bug. */
export function hex(category: Category, id: string): string {
  const h = swatch(category, id);
  if (h === undefined) throw new Error(`no swatch ${category}.${id}`);
  return h;
}

/** Repeatable numbers in [0, 1): the same look always draws the same picture. */
function numbers(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

const css = (c: Color, alpha = 1): string => {
  const n = c.getHex();
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`;
};

/** The face, as colour with alpha over the skin: lips, brows, lashes, the shade under the lids and a little blush. */
export function drawFace(canvas: HTMLCanvasElement, look: Appearance): void {
  const g = canvas.getContext("2d");
  if (g === null) return;
  const { width, height } = canvas;
  const sx = width / (FACE.max[0] - FACE.min[0]);
  const sy = height / (FACE.max[1] - FACE.min[1]);
  // Metres from here on, y up.
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, width, height);
  g.setTransform(sx, 0, 0, -sy, -FACE.min[0] * sx, FACE.max[1] * sy);
  g.lineCap = "round";
  g.lineJoin = "round";
  const p = proportions(look);
  const { eye, brow, mouth } = faceLines(p);
  const skin = new Color(hex("skin", look.skin));
  const { l } = skin.getHSL({ h: 0, s: 0, l: 0 });
  const deep = skin.clone().multiplyScalar(0.42);
  const hair = new Color(hex("hairColour", look.hairColour));
  const random = numbers(11);

  const glow = (x: number, y: number, rx: number, ry: number, colour: Color, alpha: number) => {
    g.save();
    g.translate(x, y);
    g.scale(rx, ry);
    const fill = g.createRadialGradient(0, 0, 0, 0, 0, 1);
    fill.addColorStop(0, css(colour, alpha));
    fill.addColorStop(0.45, css(colour, alpha * 0.6));
    fill.addColorStop(1, css(colour, 0));
    g.fillStyle = fill;
    g.fillRect(-1, -1, 2, 2);
    g.restore();
  };
  const curve = (from: number, to: number, y: (t: number) => number, map = (t: number) => t) => {
    for (let i = 0; i <= 32; i++) {
      const t = from + ((to - from) * i) / 32;
      g.lineTo(map(t), y(t));
    }
  };

  // Fine hairs past the edge of the sculpted hair, thinning out: a sharp edge looks like a cap's. A bob hides its own,
  // and at the temples the picture, seen from the front, would smear them.
  if (look.hair !== "bob") {
    const root = hair.clone().multiplyScalar(0.7);
    const edge = (x: number) =>
      hairline(x, 0.0985 * Math.sqrt(Math.max(0, 1 - (x / 0.0745) ** 2)) - 0.0075, p.fem ? 1 : 0);
    for (let i = 0; i < 2600; i++) {
      const x = (random() * 2 - 1) * 0.056;
      const steep = (edge(x + 0.001) - edge(x - 0.001)) / 0.002;
      const reach = random() ** 2 * 0.008;
      const y = edge(x) + 0.002 - reach * Math.min(4, Math.hypot(1, steep));
      const length = 0.002 + random() * 0.003;
      const lean = x * 9 + (random() - 0.5) * 0.7;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.sin(lean) * length, y + Math.cos(lean) * length);
      g.strokeStyle = css(
        root,
        (0.6 + random() * 0.3) * (1 - reach / 0.0095) * smoothstep(0.056, 0.04, Math.abs(x)),
      );
      g.lineWidth = 0.0004;
      g.stroke();
    }
  }

  const flush = skin.clone().lerp(new Color("#c2433a"), 0.55);
  const [ex, ey] = eyeCentre("L");
  // Redness shows less the deeper the skin.
  const ruddy = Math.min(1, l * 1.5);
  glow(0, 1.594, 0.013, 0.01, flush, 0.16 * ruddy);
  for (const s of SIDES)
    glow(sign(s) * 0.04, 1.589, 0.021, 0.015, flush, (p.fem ? 0.28 : 0.2) * ruddy);

  const lips = skin.clone().lerp(new Color(l > 0.5 ? "#b2413f" : "#7c2f33"), p.fem ? 0.6 : 0.46);
  g.beginPath();
  curve(-mouth.half, mouth.half, mouth.upper);
  curve(mouth.half, -mouth.half, mouth.lower);
  g.closePath();
  g.fillStyle = css(lips, 0.85);
  g.strokeStyle = css(lips, 0.3);
  g.lineWidth = 0.0012;
  g.fill();
  g.stroke();
  glow(0, mouth.line(0) - 0.0045, 0.009, 0.0022, new Color("#ffffff"), 0.12);
  g.beginPath();
  curve(-mouth.half - 0.0008, mouth.half + 0.0008, mouth.line);
  g.strokeStyle = css(lips.clone().multiplyScalar(0.45), 0.6);
  g.lineWidth = 0.0007;
  g.stroke();

  for (const side of SIDES) {
    const s = sign(side);
    const at = (u: number) => s * (ex + u);
    // The hollow over the lid, deepest towards the nose, and a faint one under the eye.
    glow(at(-0.001), ey + 0.0105, 0.021, 0.0075, deep, 0.26);
    glow(at(0), ey - 0.009, 0.017, 0.005, deep, 0.16);

    // Lashes: a line that thickens outwards along the upper lid, with a flick past the corner on the curved frame.
    const lash = new Color("#120b09");
    g.beginPath();
    curve(eye.from - 0.0003, eye.to + 0.0004, (u) => ey + eye.upper(u) - 0.0012, at);
    curve(
      eye.to + (p.fem ? 0.0032 : 0.0008),
      eye.from,
      (u) =>
        ey +
        eye.upper(Math.min(u, eye.to)) +
        Math.max(0, u - eye.to) * 0.62 +
        (p.fem ? 0.0013 : 0.0007) * (0.55 + 0.45 * (u / eye.to)),
      at,
    );
    g.closePath();
    g.fillStyle = css(lash, 0.96);
    g.fill();
    g.beginPath();
    curve(eye.from * 0.7, eye.to, (u) => ey + eye.lower(u) - 0.0007, at);
    g.strokeStyle = css(lash, p.fem ? 0.5 : 0.32);
    g.lineWidth = 0.0008;
    g.stroke();

    // Brows: a soft body with hairs that lie along it, turning outwards from the nose.
    const ink = hair.clone().multiplyScalar(0.62).lerp(new Color("#2a1a12"), 0.35);
    g.beginPath();
    curve(brow.from + 0.002, brow.to, (u) => ey + brow.at(u) + brow.thick(u) * 0.7, at);
    curve(brow.to, brow.from + 0.002, (u) => ey + brow.at(u) - brow.thick(u) * 0.7, at);
    g.closePath();
    g.fillStyle = css(ink, 0.62);
    g.fill();
    for (let i = 0; i < 130; i++) {
      const t = random();
      const u = brow.from + (brow.to - brow.from) * t;
      const off = (random() * 2 - 1) * brow.thick(u);
      const lean = 1.15 - t * 1.25;
      const length = 0.0034 - t * 0.0008;
      const y = ey + brow.at(u) + off;
      g.beginPath();
      g.moveTo(at(u), y);
      g.lineTo(
        at(u + Math.cos(lean) * length),
        y + Math.sin(lean) * length * (off > 0 ? 0.35 : 0.9),
      );
      g.strokeStyle = css(ink, 0.35 + random() * 0.45);
      g.lineWidth = 0.00045;
      g.stroke();
    }
  }
}

/** An eye seen from the front, edge to edge: sclera, iris with its fibres and dark rim, pupil and a catchlight. */
export function drawIris(canvas: HTMLCanvasElement, look: Appearance): void {
  const g = canvas.getContext("2d");
  if (g === null) return;
  const r = canvas.width / 2;
  const iris = 0.0083 / EYE_RADIUS;
  g.setTransform(r, 0, 0, r, r, r);
  const white = g.createRadialGradient(0, 0, iris, 0, 0, 1);
  white.addColorStop(0, "#eee9e4");
  white.addColorStop(0.55, "#dfd6d0");
  white.addColorStop(1, "#a98d85");
  g.fillStyle = white;
  g.fillRect(-1, -1, 2, 2);
  const colour = new Color(hex("eyes", look.eyes));
  const disc = (x: number, y: number, radius: number, fill: string | CanvasGradient) => {
    g.beginPath();
    g.arc(x, y, radius, 0, Math.PI * 2);
    g.fillStyle = fill;
    g.fill();
  };
  const ring = g.createRadialGradient(0, 0, iris * 0.3, 0, 0, iris * 1.05);
  ring.addColorStop(0, css(colour.clone().multiplyScalar(0.75)));
  ring.addColorStop(0.5, css(colour.clone().lerp(new Color("#ffffff"), 0.06)));
  ring.addColorStop(0.82, css(colour.clone().multiplyScalar(0.5)));
  ring.addColorStop(0.95, css(colour.clone().multiplyScalar(0.12)));
  ring.addColorStop(1, css(colour.clone().multiplyScalar(0.12), 0));
  disc(0, 0, iris * 1.05, ring);
  const random = numbers(5);
  g.lineWidth = 0.009;
  for (let i = 0; i < 90; i++) {
    const a = random() * Math.PI * 2;
    const from = iris * (0.42 + random() * 0.1);
    const to = iris * (0.62 + random() * 0.26);
    g.beginPath();
    g.moveTo(Math.cos(a) * from, Math.sin(a) * from);
    g.lineTo(Math.cos(a) * to, Math.sin(a) * to);
    g.strokeStyle = random() > 0.5 ? "rgba(255,240,215,0.2)" : "rgba(10,5,0,0.25)";
    g.stroke();
  }
  // The lid's shadow over the top of the eye.
  const shade = g.createLinearGradient(0, -0.55, 0, 0);
  shade.addColorStop(0, "rgba(20,10,8,0.6)");
  shade.addColorStop(1, "rgba(20,10,8,0)");
  g.fillStyle = shade;
  g.fillRect(-1, -1, 2, 1);
  disc(0, 0, iris * 0.42, "#050404");
  disc(-iris * 0.3, -iris * 0.36, iris * 0.17, "rgba(255,255,255,0.92)");
  disc(iris * 0.34, iris * 0.36, iris * 0.08, "rgba(255,255,255,0.4)");
}

/** Strands running up the picture: light and dark lines the hair's colour is multiplied by. */
export function drawStrands(canvas: HTMLCanvasElement): void {
  const g = canvas.getContext("2d");
  if (g === null) return;
  const { width, height } = canvas;
  g.fillStyle = "#d2d2d2";
  g.fillRect(0, 0, width, height);
  const random = numbers(3);
  for (let i = 0; i < 700; i++) {
    const x = random() * width;
    const y = random() * height;
    const length = height * (0.35 + random() * 0.6);
    const bend = (random() - 0.5) * 7;
    const light = random() > 0.48;
    g.strokeStyle = light
      ? `rgba(255,255,255,${0.08 + random() * 0.24})`
      : `rgba(60,60,60,${0.05 + random() * 0.17})`;
    g.lineWidth = 0.6 + random() * 1.2;
    // Drawn again past each edge it crosses, so the picture tiles.
    for (const dx of [-width, 0, width])
      for (const dy of [-height, 0]) {
        g.beginPath();
        g.moveTo(x + dx, y + dy);
        g.quadraticCurveTo(x + dx + bend, y + dy + length / 2, x + dx, y + dy + length);
        g.stroke();
      }
  }
}

/** The top's print, drawn for its colour: a campus wordmark, a letter patch or a small badge. */
export function drawPrint(canvas: HTMLCanvasElement, look: Appearance): void {
  const g = canvas.getContext("2d");
  if (g === null) return;
  const size = canvas.width;
  g.clearRect(0, 0, size, size);
  const pale =
    look.topColour === "cream" || look.topColour === "heather" || look.topColour === "mustard";
  const ink = pale ? "#24262b" : "#efe8d8";
  g.textAlign = "center";
  g.textBaseline = "middle";
  if (look.top === "hoodie") {
    g.fillStyle = ink;
    g.font = `800 ${size * 0.2}px system-ui, sans-serif`;
    g.save();
    g.translate(size / 2, size * 0.47);
    g.scale(1, 1.25);
    g.fillText("NEWNHAM", 0, 0, size * 0.92);
    g.restore();
    g.fillRect(size * 0.2, size * 0.66, size * 0.6, size * 0.012);
    g.font = `600 ${size * 0.075}px system-ui, sans-serif`;
    g.fillText("CAMPUS  ·  TORONTO", size / 2, size * 0.75, size * 0.8);
  } else if (look.top === "varsity") {
    g.font = `900 ${size * 0.86}px Georgia, serif`;
    g.lineJoin = "round";
    g.lineWidth = size * 0.07;
    g.strokeStyle = ink;
    g.strokeText("N", size / 2, size * 0.54);
    g.fillStyle = hex("topColour", look.topColour);
    g.fillText("N", size / 2, size * 0.54);
    g.lineWidth = size * 0.025;
    g.strokeStyle = pale ? "#efe8d8" : "#24262b";
    g.strokeText("N", size / 2, size * 0.54);
  } else if (look.top === "tee") {
    g.strokeStyle = ink;
    g.lineWidth = size * 0.05;
    g.beginPath();
    g.arc(size / 2, size / 2, size * 0.38, 0, Math.PI * 2);
    g.stroke();
    g.fillStyle = ink;
    g.font = `800 ${size * 0.45}px system-ui, sans-serif`;
    g.fillText("N", size / 2, size * 0.53);
  }
}

/**
 * Mixes the material's map over the vertex colour by its alpha: a print on a dark top, brows and lips on skin. With
 * `grain`, threads and a slight unevenness show on the cloth, fixed to the rest pose and gone before they alias.
 */
export function overlay(material: MeshStandardMaterial, grain = false): void {
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    // three multiplies the map by the vertex colour; this one goes over it after the colour instead.
    shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>", "").replace(
      "#include <color_fragment>",
      `#include <color_fragment>
      ${grain ? GRAIN : ""}
      #ifdef USE_MAP
      vec4 drawn = texture2D( map, vMapUv );
      // Off the picture, a triangle that spans the back has so steep a coordinate that its smallest mip, the whole
      // picture's average, would tint it.
      if ( any( greaterThan( abs( vMapUv - 0.5 ), vec2( 0.5 ) ) ) ) drawn.a = 0.0;
      diffuseColor.rgb = mix( diffuseColor.rgb, drawn.rgb, drawn.a );
      #endif`,
    );
    if (!grain) return;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vRest;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRest = position;");
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <common>",
      "#include <common>\nvarying vec3 vRest;",
    );
  };
  material.customProgramCacheKey = () => (grain ? "avatar-cloth" : "avatar-overlay");
}

const GRAIN = `
      vec3 thread = vRest * 2100.0;
      float seen = 1.0 - smoothstep( 0.6, 2.2, max( max( fwidth( thread.x ), fwidth( thread.y ) ), fwidth( thread.z ) ) );
      float weave = sin( thread.x + thread.z ) * sin( thread.y );
      vec3 q = vRest * 46.0;
      float uneven = sin( q.x + 2.0 * sin( q.y * 0.7 ) ) * sin( q.y * 1.3 + 1.7 * sin( q.z ) ) * sin( q.z + 0.4 );
      diffuseColor.rgb *= 1.0 + 0.16 * weave * seen + 0.045 * uneven;`;
