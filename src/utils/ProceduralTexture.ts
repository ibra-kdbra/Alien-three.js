import * as THREE from "three";

/**
 * Procedural canvas textures — every surface detail in the game is generated
 * here at boot, so there are zero texture downloads and the look stays fully
 * deterministic (seeded rand).
 *
 * Each maker returns { map, bump } sharing one canvas render: the color map
 * carries the design, the bump map (same image) gives cheap surface relief.
 */

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  return [canvas, canvas.getContext("2d")!];
}

function toTextures(canvas: HTMLCanvasElement, bumpFrom?: HTMLCanvasElement) {
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  const bump = new THREE.CanvasTexture(bumpFrom ?? canvas);
  bump.wrapS = bump.wrapT = THREE.RepeatWrapping;
  return { map, bump };
}

/** Grease, dust streaks, and micro-scratches over any base. */
function weather(
  ctx: CanvasRenderingContext2D,
  size: number,
  rand: () => number,
  amount = 60,
) {
  for (let i = 0; i < amount; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 4 + rand() * 26;
    const dark = rand() > 0.45;
    ctx.strokeStyle = dark
      ? `rgba(0,0,0,${0.05 + rand() * 0.1})`
      : `rgba(255,255,255,${0.03 + rand() * 0.07})`;
    ctx.lineWidth = 0.5 + rand() * 1.2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() - 0.5) * len, y + (rand() - 0.5) * len);
    ctx.stroke();
  }
}

/** Ship hull: paneling, rivets, worn edges. */
export function hullTexture(base = "#8d8f90") {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const rand = mulberry32(101);

  ctx.fillStyle = base;
  ctx.fillRect(0, 0, size, size);

  // Panel grid with per-panel tone variance
  const cols = 4;
  const rows = 5;
  for (let cx = 0; cx < cols; cx++) {
    for (let cy = 0; cy < rows; cy++) {
      const w = size / cols;
      const h = size / rows;
      const tone = (rand() - 0.5) * 22;
      ctx.fillStyle = `rgba(${tone > 0 ? 255 : 0},${tone > 0 ? 255 : 0},${tone > 0 ? 255 : 0},${Math.abs(tone) / 255})`;
      ctx.fillRect(cx * w + 1, cy * h + 1, w - 2, h - 2);
      // Panel seam
      ctx.strokeStyle = "rgba(10,14,20,0.32)";
      ctx.lineWidth = 1.2;
      ctx.strokeRect(cx * w + 0.5, cy * h + 0.5, w - 1, h - 1);
      // Rivets in the corners
      ctx.fillStyle = "rgba(20,24,30,0.7)";
      for (const [rx, ry] of [
        [cx * w + 5, cy * h + 5],
        [cx * w + w - 5, cy * h + 5],
        [cx * w + 5, cy * h + h - 5],
        [cx * w + w - 5, cy * h + h - 5],
      ]) {
        ctx.beginPath();
        ctx.arc(rx, ry, 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // A few hazard chevrons and a hull stencil
  ctx.fillStyle = "rgba(217,106,30,0.8)";
  ctx.fillRect(8, size - 26, 54, 10);
  ctx.fillStyle = "rgba(20,26,34,0.85)";
  ctx.font = "bold 13px monospace";
  ctx.fillText("AURA-9", 10, size - 32);

  // Grime: dust settles in streaks below seams and runs down the panels
  for (let i = 0; i < 60; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 10 + rand() * 60;
    const g = ctx.createLinearGradient(x, y, x, y + len);
    g.addColorStop(0, `rgba(48,40,34,${0.12 + rand() * 0.2})`);
    g.addColorStop(1, "rgba(48,40,34,0)");
    ctx.fillStyle = g;
    ctx.fillRect(x, y, 1 + rand() * 3, len);
  }

  weather(ctx, size, rand, 80);
  return toTextures(canvas);
}

/** EVA suit fabric: woven micro-pattern with faint seams. */
export function suitTexture() {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size);
  const rand = mulberry32(303);

  ctx.fillStyle = "#d8d3c8";
  ctx.fillRect(0, 0, size, size);

  // Weave noise
  for (let y = 0; y < size; y += 2) {
    for (let x = 0; x < size; x += 2) {
      const v = (rand() - 0.5) * 14;
      ctx.fillStyle = `rgba(${v > 0 ? 255 : 40},${v > 0 ? 255 : 38},${v > 0 ? 250 : 34},${Math.abs(v) / 200})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }
  // Quilted seams
  ctx.strokeStyle = "rgba(120,112,100,0.35)";
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(0, (i * size) / 4);
    ctx.lineTo(size, (i * size) / 4);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo((i * size) / 4, 0);
    ctx.lineTo((i * size) / 4, size);
    ctx.stroke();
  }
  return toTextures(canvas);
}

/** Supply crate: brushed metal, stencil, hazard stripe. */
export function crateTexture(
  o: { base?: string; title?: string; line?: string; tag?: string; seed?: number } = {},
) {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const rand = mulberry32(o.seed ?? 404);

  ctx.fillStyle = o.base ?? "#39404c";
  ctx.fillRect(0, 0, size, size);

  // Brushed metal streaks
  for (let i = 0; i < 160; i++) {
    const y = rand() * size;
    ctx.strokeStyle = `rgba(${rand() > 0.5 ? 255 : 0},255,255,${0.015 + rand() * 0.03})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y + (rand() - 0.5) * 6);
    ctx.stroke();
  }

  // Hazard stripe band
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, size * 0.42, size, size * 0.16);
  ctx.clip();
  for (let x = -size; x < size * 2; x += 26) {
    ctx.fillStyle = "rgba(255,170,68,0.85)";
    ctx.beginPath();
    ctx.moveTo(x, size * 0.58);
    ctx.lineTo(x + 13, size * 0.42);
    ctx.lineTo(x + 26, size * 0.42);
    ctx.lineTo(x + 13, size * 0.58);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Stencils
  ctx.fillStyle = "rgba(220,228,236,0.8)";
  ctx.font = "bold 22px monospace";
  ctx.fillText(o.title ?? "MERIDIAN", 16, 40);
  ctx.font = "bold 12px monospace";
  ctx.fillText(o.line ?? "O₂ RESUPPLY // KEEP CLEAR", 16, 60);
  ctx.fillText(o.tag ?? "CACHE 07-A", 16, size - 18);

  weather(ctx, size, rand, 90);
  return toTextures(canvas);
}

/**
 * The landing pad's paint, for a disc of `radius` metres seen from above
 * (canvas up is −Z, the ship's tail and ramp; right is +X). Everything a
 * working pad has on it, worn: exhaust soot under the ship, plate seams
 * with rivets, an edge line and heading ticks, a dashed touchdown ring, a
 * centre mark, a lane out from the ramp with chevrons, the pad's number,
 * and regolith blown in over the rim. Transparent where there is no paint.
 */
export function padMarkingsTexture(radius: number): THREE.CanvasTexture {
  const size = 1024;
  const [canvas, ctx] = makeCanvas(size);
  const rand = mulberry32(911);
  const c = size / 2;
  const m = c / radius; // px per metre
  const ring = (r: number, w: number, style: string, from = 0, to = Math.PI * 2) => {
    ctx.strokeStyle = style;
    ctx.lineWidth = w * m;
    ctx.beginPath();
    ctx.arc(c, c, r * m, from, to);
    ctx.stroke();
  };

  // Soot: the engines' wash under the ship, in streaks running outward
  const soot = ctx.createRadialGradient(c, c, 0, c, c, 4.6 * m);
  soot.addColorStop(0, "rgba(10,9,8,0.5)");
  soot.addColorStop(0.6, "rgba(10,9,8,0.28)");
  soot.addColorStop(1, "rgba(10,9,8,0)");
  ctx.fillStyle = soot;
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 90; i++) {
    const a = rand() * Math.PI * 2;
    const r0 = (0.6 + rand() * 1.5) * m;
    const r1 = (3 + rand() * 3.2) * m;
    ctx.strokeStyle = `rgba(8,7,6,${0.05 + rand() * 0.1})`;
    ctx.lineWidth = (0.08 + rand() * 0.3) * m;
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(a) * r0, c + Math.sin(a) * r0);
    ctx.lineTo(c + Math.cos(a) * r1, c + Math.sin(a) * r1);
    ctx.stroke();
  }

  // Plate seams (a dark groove with a lit lip) and rivets along them
  const seam = (draw: () => void) => {
    ctx.strokeStyle = "rgba(6,8,10,0.55)";
    ctx.lineWidth = 2.5;
    draw();
    ctx.translate(1, 1);
    ctx.strokeStyle = "rgba(255,255,255,0.07)";
    ctx.lineWidth = 1;
    draw();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  };
  for (const r of [1.6, 4.0, 6.0]) seam(() => {
    ctx.beginPath();
    ctx.arc(c, c, r * m, 0, Math.PI * 2);
    ctx.stroke();
  });
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + Math.PI / 12;
    seam(() => {
      ctx.beginPath();
      ctx.moveTo(c + Math.cos(a) * 1.6 * m, c + Math.sin(a) * 1.6 * m);
      ctx.lineTo(c + Math.cos(a) * (radius - 0.05) * m, c + Math.sin(a) * (radius - 0.05) * m);
      ctx.stroke();
    });
    for (let r = 1.9; r < radius - 0.2; r += 0.55) {
      for (const s of [-1, 1]) {
        const x = c + Math.cos(a) * r * m + Math.cos(a + Math.PI / 2) * s * 4;
        const y = c + Math.sin(a) * r * m + Math.sin(a + Math.PI / 2) * s * 4;
        ctx.fillStyle = "rgba(200,205,210,0.22)";
        ctx.fillRect(x - 1, y - 1, 2.2, 2.2);
      }
    }
  }

  // Edge line and heading ticks
  ring(radius - 0.55, 0.14, "rgba(226,226,214,0.9)");
  for (let d = 0; d < 360; d += 10) {
    const a = (d * Math.PI) / 180;
    const long = d % 30 === 0;
    const r0 = radius - 0.75 - (long ? 0.45 : 0.22);
    ctx.strokeStyle = "rgba(226,226,214,0.85)";
    ctx.lineWidth = (long ? 0.09 : 0.06) * m;
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(a) * r0 * m, c + Math.sin(a) * r0 * m);
    ctx.lineTo(c + Math.cos(a) * (radius - 0.75) * m, c + Math.sin(a) * (radius - 0.75) * m);
    ctx.stroke();
  }

  // Touchdown ring, dashed, and the centre mark
  for (let i = 0; i < 24; i++) {
    const a0 = (i / 24) * Math.PI * 2;
    ring(5.1, 0.32, "rgba(232,176,38,0.92)", a0, a0 + (Math.PI * 2) / 24 * 0.68);
  }
  ring(1.0, 0.12, "rgba(226,226,214,0.85)");
  ctx.strokeStyle = "rgba(226,226,214,0.85)";
  ctx.lineWidth = 0.12 * m;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    ctx.beginPath();
    ctx.moveTo(c + dx * 1.3 * m, c + dy * 1.3 * m);
    ctx.lineTo(c + dx * 2.1 * m, c + dy * 2.1 * m);
    ctx.stroke();
  }

  // The lane from the ramp's foot to the edge: dashed sides, chevrons out
  ctx.strokeStyle = "rgba(226,226,214,0.8)";
  ctx.lineWidth = 0.1 * m;
  ctx.setLineDash([0.45 * m, 0.3 * m]);
  for (const x of [-0.95, 0.95]) {
    ctx.beginPath();
    ctx.moveTo(c + x * m, c - 4.9 * m);
    ctx.lineTo(c + x * m, c - (radius - 0.9) * m);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.strokeStyle = "rgba(232,176,38,0.9)";
  ctx.lineWidth = 0.14 * m;
  for (const z of [5.4, 6.0, 6.6]) {
    ctx.beginPath();
    ctx.moveTo(c - 0.5 * m, c - (z - 0.3) * m);
    ctx.lineTo(c, c - z * m);
    ctx.lineTo(c + 0.5 * m, c - (z - 0.3) * m);
    ctx.stroke();
  }

  // The pad's number, by the nose, read from the edge looking in
  ctx.fillStyle = "rgba(226,226,214,0.9)";
  ctx.font = `900 ${Math.round(0.95 * m)}px "Arial Black", "Helvetica Neue", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("LZ-1", c, c + 6.05 * m);

  // Wear: paint chipped away in specks and scuffs, heaviest on the paths
  // feet and cargo take (ramp to the port side)
  ctx.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 2600; i++) {
    ctx.fillStyle = `rgba(0,0,0,${0.25 + rand() * 0.6})`;
    const r = 0.5 + rand() * 2.4;
    ctx.beginPath();
    ctx.arc(rand() * size, rand() * size, r, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let i = 0; i < 70; i++) {
    const t = rand();
    const x = c + (-0.4 - t * 5.5 + (rand() - 0.5) * 1.6) * m;
    const y = c + (-4.6 + t * 4 + (rand() - 0.5) * 1.6) * m;
    ctx.fillStyle = `rgba(0,0,0,${0.15 + rand() * 0.3})`;
    ctx.beginPath();
    ctx.ellipse(x, y, (0.1 + rand() * 0.3) * m, (0.04 + rand() * 0.1) * m, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalCompositeOperation = "source-over";

  // Regolith blown in over the rim: fine drifts along the edge, thinning
  // fast toward the middle
  for (let i = 0; i < 900; i++) {
    const a = rand() * Math.PI * 2;
    const r = radius - 0.15 - Math.pow(rand(), 3) * 2.2;
    ctx.fillStyle = `rgba(122,88,66,${0.03 + rand() * 0.07})`;
    ctx.beginPath();
    ctx.ellipse(c + Math.cos(a) * r * m, c + Math.sin(a) * r * m, (0.08 + rand() * 0.3) * m, (0.02 + rand() * 0.05) * m, a + Math.PI / 2, 0, Math.PI * 2);
    ctx.fill();
  }
  weather(ctx, size, rand, 260);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Yellow and black diagonal hazard stripes, worn, to wrap a pad's edge. */
export function hazardBandTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 32;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const rand = mulberry32(77);
  ctx.fillStyle = "#1a1b1c";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#b38a22";
  for (let x = -h; x < w + h; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, h);
    ctx.lineTo(x + 16, h);
    ctx.lineTo(x + 16 + h, 0);
    ctx.lineTo(x + h, 0);
    ctx.fill();
  }
  // Chipped and dusted from the bottom up
  for (let i = 0; i < 500; i++) {
    const y = h - Math.pow(rand(), 1.8) * h;
    ctx.fillStyle = rand() > 0.4 ? `rgba(110,80,60,${0.15 + rand() * 0.3})` : `rgba(20,20,20,${0.2 + rand() * 0.4})`;
    ctx.fillRect(rand() * w, y, 1 + rand() * 3, 1 + rand() * 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

/**
 * Engine scorch on the ground round a pad: an annulus from `inner` to
 * `outer` metres, darkest at the deck's edge, in blast streaks, with
 * patchy margins (alpha only where the ground is burnt).
 */
export function scorchTexture(inner: number, outer: number): THREE.CanvasTexture {
  const size = 512;
  const [canvas, ctx] = makeCanvas(size);
  const rand = mulberry32(5150);
  const c = size / 2;
  const m = c / outer;
  const g = ctx.createRadialGradient(c, c, inner * m, c, c, outer * m);
  g.addColorStop(0, "rgba(14,11,9,0.95)");
  g.addColorStop(0.3, "rgba(20,15,12,0.85)");
  g.addColorStop(0.6, "rgba(26,19,15,0.5)");
  g.addColorStop(0.85, "rgba(30,22,17,0.18)");
  g.addColorStop(1, "rgba(30,22,17,0)");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(c, c, outer * m, 0, Math.PI * 2);
  ctx.arc(c, c, inner * m, 0, Math.PI * 2, true);
  ctx.fill();
  for (let i = 0; i < 160; i++) {
    const a = rand() * Math.PI * 2;
    const r1 = (inner + (0.4 + rand() * 0.9) * (outer - inner)) * m;
    ctx.strokeStyle = `rgba(12,9,7,${0.05 + rand() * 0.12})`;
    ctx.lineWidth = 2 + rand() * 9;
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(a) * inner * m, c + Math.sin(a) * inner * m);
    ctx.lineTo(c + Math.cos(a) * r1, c + Math.sin(a) * r1);
    ctx.stroke();
  }
  ctx.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 380; i++) {
    const a = rand() * Math.PI * 2;
    const r = (inner + (0.25 + rand() * 0.75) * (outer - inner)) * m;
    ctx.fillStyle = `rgba(0,0,0,${0.05 + rand() * 0.2})`;
    ctx.beginPath();
    ctx.arc(c + Math.cos(a) * r, c + Math.sin(a) * r, 2 + rand() * 7, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalCompositeOperation = "source-over";
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** The pad console's screen: who is parked here, and the oxygen line. */
export function consoleScreenTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 160;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#031412";
  ctx.fillRect(0, 0, 256, 160);
  ctx.fillStyle = "rgba(60,255,210,0.06)";
  for (let y = 0; y < 160; y += 3) ctx.fillRect(0, y, 256, 1);
  ctx.fillStyle = "#5fffd8";
  ctx.font = "bold 26px monospace";
  ctx.fillText("LZ-1  AURA-9", 14, 36);
  ctx.font = "18px monospace";
  ctx.fillStyle = "#3fd8b6";
  ctx.fillText("O2 LINE   READY", 14, 70);
  ctx.fillText("FUEL      62%", 14, 96);
  ctx.fillText("HULL      NOMINAL", 14, 122);
  ctx.fillStyle = "#5fffd8";
  for (let i = 0; i < 10; i++) ctx.fillRect(14 + i * 13, 136, 9, 10);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * A fumarole field's crust, for a disc (centre in the middle): sulphur and
 * pale sinter crusted round the vents, cracked into plates, stained dark
 * and wet around each mouth, ragged at its edge where it thins into the
 * regolith. `mouths` are the vents' positions in the disc, −1..1.
 */
export function ventCrustTexture(seed: number, mouths: [number, number][]): THREE.CanvasTexture {
  const size = 512;
  const [canvas, ctx] = makeCanvas(size);
  const rand = mulberry32(seed);
  const c = size / 2;
  // A ragged blob of crust: many overlapping soft patches, densest inside
  for (let i = 0; i < 260; i++) {
    const a = rand() * Math.PI * 2;
    const r = Math.pow(rand(), 0.7) * c * 0.82;
    const x = c + Math.cos(a) * r;
    const y = c + Math.sin(a) * r;
    const s = 18 + rand() * 46;
    const g = ctx.createRadialGradient(x, y, 0, x, y, s);
    // Mostly pale sinter and ochre; sulphur yellow in patches
    const kind = rand();
    const col =
      kind > 0.72
        ? `${196 + rand() * 30},${178 + rand() * 30},${70 + rand() * 30}`
        : kind > 0.35
          ? `${168 + rand() * 30},${140 + rand() * 25},${92 + rand() * 25}`
          : `${196 + rand() * 25},${190 + rand() * 25},${168 + rand() * 25}`;
    g.addColorStop(0, `rgba(${col},${0.22 + rand() * 0.25})`);
    g.addColorStop(1, `rgba(${col},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(x - s, y - s, s * 2, s * 2);
  }
  // Cracks: dark polylines wandering across the crust
  ctx.lineCap = "round";
  for (let i = 0; i < 70; i++) {
    let x = c + (rand() - 0.5) * size * 0.7;
    let y = c + (rand() - 0.5) * size * 0.7;
    let a = rand() * Math.PI * 2;
    ctx.strokeStyle = `rgba(40,32,18,${0.25 + rand() * 0.35})`;
    ctx.lineWidth = 0.8 + rand() * 1.8;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let k = 0; k < 6; k++) {
      a += (rand() - 0.5) * 1.2;
      x += Math.cos(a) * (8 + rand() * 18);
      y += Math.sin(a) * (8 + rand() * 18);
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // Each mouth: a dark wet stain with a bright rim of fresh crystals
  for (const [mx, my] of mouths) {
    const x = c + mx * c;
    const y = c - my * c;
    const wet = ctx.createRadialGradient(x, y, 0, x, y, 48);
    wet.addColorStop(0, "rgba(34,30,14,0.85)");
    wet.addColorStop(0.5, "rgba(70,62,20,0.5)");
    wet.addColorStop(1, "rgba(70,62,20,0)");
    ctx.fillStyle = wet;
    ctx.fillRect(x - 48, y - 48, 96, 96);
    for (let k = 0; k < 60; k++) {
      const a = rand() * Math.PI * 2;
      const r = 22 + rand() * 30;
      ctx.fillStyle = `rgba(${230 + rand() * 25},${215 + rand() * 30},${70 + rand() * 50},${0.4 + rand() * 0.5})`;
      ctx.fillRect(x + Math.cos(a) * r, y + Math.sin(a) * r, 1.5 + rand() * 2.5, 1.5 + rand() * 2.5);
    }
  }
  // Thin it out toward the edge, unevenly
  ctx.globalCompositeOperation = "destination-in";
  const edge = ctx.createRadialGradient(c, c, c * 0.45, c, c, c);
  edge.addColorStop(0, "rgba(0,0,0,1)");
  edge.addColorStop(0.75, "rgba(0,0,0,0.55)");
  edge.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, size, size);
  ctx.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 900; i++) {
    const a = rand() * Math.PI * 2;
    const r = c * (0.62 + rand() * 0.38);
    ctx.fillStyle = `rgba(0,0,0,${0.1 + rand() * 0.4})`;
    ctx.beginPath();
    ctx.ellipse(c + Math.cos(a) * r, c + Math.sin(a) * r, 1.5 + rand() * 5, 1 + rand() * 3, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalCompositeOperation = "source-over";
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

let puff: THREE.CanvasTexture | null = null;
/** A soft, lumpy puff of gas or smoke (white; tinted by whoever draws it). */
export function puffTexture(): THREE.CanvasTexture {
  if (puff) return puff;
  const size = 64;
  const [canvas, ctx] = makeCanvas(size);
  const rand = mulberry32(31);
  for (let i = 0; i < 9; i++) {
    const x = 32 + (rand() - 0.5) * 18;
    const y = 32 + (rand() - 0.5) * 18;
    const r = 12 + rand() * 12;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, "rgba(255,255,255,0.35)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  puff = new THREE.CanvasTexture(canvas);
  return puff;
}
