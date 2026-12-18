// 锅形：只在服务上算（这里可以用 Math.cos），算好的点发给网页，两边用同一串点。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { greedy } from "../../core/bot";
import { buildPan, CELL, GRID, HOLD, type Pan, Sim, SPAN } from "../../core/sim";
import { quantize } from "../../core/input";

const AREA = 2.6; // 每只锅底面积差不多（细长的锅转起来会出格子，就缩小一点）
const MAX_R = 1.12; // 转到哪个角度都不出格子

// raw 给出锅边的几圈点：第一圈是外沿，后面的是中间挖掉的洞
// spin：有正反的锅（便便）只在正着的左右这么多弧度里转，别的随便转
type Shape = { id: string; name: string; raw: () => number[][]; spin?: number };

function polar(r: (t: number) => number, n = 160) {
  const a: number[] = [];
  for (let k = 0; k < n; k++) {
    const t = (k / n) * Math.PI * 2, rr = r(t);
    a.push(rr * Math.cos(t), rr * Math.sin(t));
  }
  return a;
}

function roundedPolygon(sides: number, cornerR: number, per = 10) {
  // 外接圆半径 1 的正多边形，每个角换成圆弧
  const a: number[] = [];
  const inR = Math.cos(Math.PI / sides); // 内切圆半径
  const cR = (1 - cornerR / inR) ; // 圆弧圆心到中心的距离（按比例缩，保持边相切）
  for (let s = 0; s < sides; s++) {
    const mid = (s / sides) * Math.PI * 2 + Math.PI / sides; // 顶点方向
    const cx = Math.cos(mid) * cR, cy = Math.sin(mid) * cR;
    for (let k = 0; k <= per; k++) {
      const t = mid - Math.PI / sides + (k / per) * ((Math.PI * 2) / sides);
      a.push(cx + cornerR * Math.cos(t), cy + cornerR * Math.sin(t));
    }
  }
  return a;
}

// 折线圈每次把角切掉一点，切几次就圆了
function rounded(pts: number[][], times: number) {
  let p = pts;
  for (let i = 0; i < times; i++) {
    const q: number[][] = [];
    for (let k = 0; k < p.length; k++) {
      const a = p[k], b = p[(k + 1) % p.length];
      q.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]], [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    p = q;
  }
  return p.flat();
}

// 圆弧上的点，角度用度，从 a0 走到 a1
function arc(cx: number, cy: number, r: number, a0: number, a1: number, n = 40) {
  const a: number[][] = [];
  for (let k = 0; k <= n; k++) {
    const t = ((a0 + ((a1 - a0) * k) / n) * Math.PI) / 180;
    a.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
  }
  return a;
}

const NECK = 17.2; // 哑铃中间那根杆和两头圆的交点（度）：杆宽 2 × 0.44 × sin(17.2°) ≈ 0.26

export const SHAPES: Shape[] = [
  { id: "circle", name: "圆锅", raw: () => [polar(() => 1)] },
  { id: "ellipse", name: "椭圆锅", raw: () => { const a: number[] = []; for (let k = 0; k < 160; k++) { const t = (k / 160) * Math.PI * 2; a.push(1.18 * Math.cos(t), 0.85 * Math.sin(t)); } return [a]; } },
  { id: "triangle", name: "三角锅", raw: () => [roundedPolygon(3, 0.3)] },
  { id: "square", name: "方锅", raw: () => [roundedPolygon(4, 0.32)] },
  { id: "hexagon", name: "六角锅", raw: () => [roundedPolygon(6, 0.2)] },
  { id: "bean", name: "豆子锅", raw: () => [polar((t) => 1 - 0.36 * Math.max(0, Math.sin(t)) ** 3 + 0.08 * Math.cos(2 * t))] },
  { id: "gourd", name: "葫芦锅", raw: () => [polar((t) => { const a = 0.7, b = 0.91, c2 = Math.cos(2 * t), s2 = Math.sin(2 * t); return Math.sqrt(a * a * c2 + Math.sqrt(b ** 4 - a ** 4 * s2 * s2)); })] },
  { id: "flower", name: "梅花锅", raw: () => [polar((t) => 1 + 0.2 * Math.cos(5 * t), 200)] },
  { id: "cloud", name: "云朵锅", raw: () => [polar((t) => 0.8 + 0.2 * Math.abs(Math.cos(3.5 * t)), 240)] },
  { id: "gear", name: "齿轮锅", raw: () => [polar((t) => 0.86 + 0.14 * Math.tanh(3 * Math.cos(9 * t)), 270)] },
  { id: "fish", name: "鱼锅", raw: () => [rounded([[1.05, 0], [0.85, 0.42], [0.4, 0.62], [-0.1, 0.55], [-0.45, 0.25], [-0.95, 0.62], [-0.78, 0], [-0.95, -0.62], [-0.45, -0.25], [-0.1, -0.55], [0.4, -0.62], [0.85, -0.42]], 3)] },
  { id: "star", name: "星星锅", raw: () => [rounded(Array.from({ length: 10 }, (_, k) => { const r = k % 2 ? 0.5 : 1, t = (k / 10) * Math.PI * 2 - Math.PI / 2; return [r * Math.cos(t), r * Math.sin(t)]; }), 2)] },
  { id: "moon", name: "月牙锅", raw: () => [rounded([...arc(0, 0, 1, 51.3, 308.7), ...arc(0.45, 0, 0.8, 282.6, 77.4)], 1)] },
  { id: "cross", name: "十字锅", raw: () => [rounded([[1, -0.36], [1, 0.36], [0.36, 0.36], [0.36, 1], [-0.36, 1], [-0.36, 0.36], [-1, 0.36], [-1, -0.36], [-0.36, -0.36], [-0.36, -1], [0.36, -1], [0.36, -0.36]], 2)] },
  { id: "dumbbell", name: "哑铃锅", raw: () => [rounded([...arc(0.66, 0, 0.44, 180 - NECK, -180 + NECK), ...arc(-0.66, 0, 0.44, -NECK, -360 + NECK)], 1)] },
  { id: "horseshoe", name: "马蹄锅", raw: () => [rounded([...arc(0, 0, 1, 45, 315), ...arc(0, 0, 0.42, 315, 45)], 2)] },
  { id: "corner", name: "拐角锅", raw: () => [rounded([[-0.9, 1], [-0.2, 1], [-0.2, -0.3], [0.95, -0.3], [0.95, -1], [-0.9, -1]], 2)] },
  { id: "bolt", name: "闪电锅", raw: () => [rounded([[-0.2, -1], [0.5, -1], [0.12, -0.2], [0.55, -0.2], [-0.3, 1.05], [-0.02, 0.12], [-0.45, 0.12]], 1)] },
  // 三层堆起来、顶上一个小尖
  { id: "poop", name: "便便锅", spin: 0.35, raw: () => [rounded([[-0.95, 1], [0.95, 1], [1.05, 0.72], [0.9, 0.48], [0.68, 0.44], [0.78, 0.2], [0.62, -0.02], [0.42, -0.06], [0.48, -0.3], [0.3, -0.5], [0.18, -0.62], [0.28, -0.95], [0.02, -0.7], [-0.3, -0.52], [-0.48, -0.3], [-0.42, -0.06], [-0.62, -0.02], [-0.78, 0.2], [-0.68, 0.44], [-0.9, 0.48], [-1.05, 0.72]], 3)] },
  // 卡通的：底下两个圆，一根柱子，顶上一个圆头
  { id: "dingding", name: "丁丁锅", spin: 0.35, raw: () => [rounded([...arc(0, -0.72, 0.36, 180, 360), [0.27, -0.6], [0.3, -0.5], ...arc(0.36, 0.62, 0.38, -99, 150), ...arc(-0.36, 0.62, 0.38, 30, 279), [-0.3, -0.5], [-0.27, -0.6]], 1)] },
  { id: "ring", name: "中空锅", raw: () => [polar(() => 1), polar(() => 0.4).reverse()] },
];

// 由易到难：第 1–2 锅从第一档里抽，第 3–4 锅从第二档，第 5 锅起从第三档
export const TIERS = [
  ["circle", "ellipse", "triangle", "square", "hexagon"],
  ["bean", "gourd", "flower", "cloud", "gear", "fish"],
  ["star", "moon", "cross", "dumbbell", "horseshoe", "corner", "bolt", "ring", "poop", "dingding"],
];
export const tierOf = (stage: number) => (stage <= 2 ? 0 : stage <= 4 ? 1 : 2);

// 一圈点的有向面积
function ringArea(p: number[]) {
  let s = 0;
  for (let i = 0, m = p.length / 2, k = m - 1; i < m; k = i++) s += p[2 * k] * p[2 * i + 1] - p[2 * i] * p[2 * k + 1];
  return s / 2;
}

const normalized = new Map<string, number[][]>();
export function shapeBase(id: string) {
  let rings = normalized.get(id);
  if (!rings) {
    const sh = SHAPES.find((s) => s.id === id)!;
    const raw = sh.raw();
    // 先把锅边最小外接圆的圆心挪到原点（细长的、弯的锅转起来占地最小），再缩放到同样的面积（洞的面积扣掉）
    const outer0 = raw[0];
    let cx = outer0[0], cy = outer0[1];
    for (let it = 1; it <= 3000; it++) {
      let far = 0, fx = cx, fy = cy;
      for (let i = 0; i < outer0.length; i += 2) { const d = (outer0[i] - cx) ** 2 + (outer0[i + 1] - cy) ** 2; if (d > far) { far = d; fx = outer0[i]; fy = outer0[i + 1]; } }
      cx += (fx - cx) / (it + 1); cy += (fy - cy) / (it + 1);
    }
    let A = 0;
    raw.forEach((p, i) => { A += Math.abs(ringArea(p)) * (i ? -1 : 1); });
    const k = Math.sqrt(AREA / A);
    rings = raw.map((p) => p.map((v, i) => (v - (i % 2 ? cy : cx)) * k));
    let mr = 0;
    const outer = rings[0];
    for (let i = 0; i < outer.length; i += 2) mr = Math.max(mr, Math.hypot(outer[i], outer[i + 1]));
    if (mr > MAX_R) { const f = MAX_R / mr; rings = rings.map((p) => p.map((v) => v * f)); }
    normalized.set(id, rings);
  }
  return rings;
}

// 这一锅转多少
export function pickRot(id: string, rnd: () => number = Math.random) {
  const spin = SHAPES.find((s) => s.id === id)!.spin;
  return spin ? (rnd() * 2 - 1) * spin : rnd() * Math.PI * 2;
}

// 转一个角度；数字取到 1e-9，发给网页的 JSON 短一点
export function shapePoints(id: string, rot: number) {
  const c = Math.cos(rot), s = Math.sin(rot);
  return shapeBase(id).map((p) => {
    const out: number[] = [];
    for (let i = 0; i < p.length; i += 2) {
      out.push(Math.round((p[i] * c - p[i + 1] * s) * 1e9) / 1e9, Math.round((p[i] * s + p[i + 1] * c) * 1e9) / 1e9);
    }
    return out;
  });
}

// 起点：先在锅中间一圈里抽；中间是洞或空的锅（中空、马蹄、月牙）往外抽；再不行就取离中心最近的那格
export function pickStart(pan: Pan, rnd: () => number = Math.random): [number, number] {
  for (const [tries, R] of [[50, 0.35], [200, 0.8]]) {
    for (let i = 0; i < tries; i++) {
      const r = R * Math.sqrt(rnd()), a = rnd() * Math.PI * 2;
      const x = Math.round(r * Math.cos(a) * 1e6) / 1e6, y = Math.round(r * Math.sin(a) * 1e6) / 1e6;
      const gi = Math.floor((x + SPAN) / CELL), gj = Math.floor((y + SPAN) / CELL);
      if (pan.inside[gj * GRID + gi]) return [x, y];
    }
  }
  let best = Infinity, bx = 0, by = 0;
  for (let k = 0; k < pan.inside.length; k++) {
    if (!pan.inside[k]) continue;
    const x = -SPAN + ((k % GRID) + 0.5) * CELL, y = -SPAN + (Math.floor(k / GRID) + 0.5) * CELL, d = x * x + y * y;
    if (d < best) { best = d; bx = x; by = y; }
  }
  return [Math.round(bx * 1e6) / 1e6, Math.round(by * 1e6) / 1e6];
}

// 参考用时：自己的贪心脚本从离中心最近的锅底出发、不碰锅，几个角度取平均（步数）。
// 算一只要零点几秒，算好的记在 data/refs.json，锅形和脚本都没变就直接用
const BOT_VERSION = 2;
const REFS_FILE = process.env.REFS || new URL("../../data/refs.json", import.meta.url).pathname; // 镜像里构建时算好，放在 /app/refs.json
let saved: Record<string, number> = {};
try { saved = JSON.parse(readFileSync(REFS_FILE, "utf8")); } catch {}
const refKey = (id: string) => `${id}:${BOT_VERSION}:${SHAPES.find((s) => s.id === id)!.spin ?? ""}:${Bun.hash(JSON.stringify(shapeBase(id))).toString(36)}`;
const refs = new Map<string, number>();
export function refSteps(id: string) {
  let r = refs.get(id) ?? saved[refKey(id)];
  if (r === undefined) {
    let sum = 0;
    const spin = SHAPES.find((s) => s.id === id)!.spin;
    const rots = spin ? [-spin * 0.8, 0, spin * 0.8] : [0, 1.1, 2.3];
    for (const rot of rots) {
      const pan = buildPan(shapePoints(id, rot));
      const sim = new Sim(pan, pickStart(pan, () => 0), []);
      const bot = greedy();
      let prev: [number, number] = [0, 0];
      while (!sim.done && sim.step < 120 * 120) {
        if (sim.step % HOLD === 0) { prev = quantize(...bot(sim), prev); sim.setInput(prev[0], prev[1]); }
        sim.tick();
      }
      sum += sim.step;
    }
    r = Math.round(sum / rots.length);
    saved[refKey(id)] = r;
    try { mkdirSync(dirname(REFS_FILE), { recursive: true }); writeFileSync(REFS_FILE, JSON.stringify(saved, null, 1)); } catch {}
  }
  refs.set(id, r);
  return r;
}
