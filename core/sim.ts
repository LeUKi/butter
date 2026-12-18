// 网页和服务共用的物理。网页边玩边算，服务拿交上来的操作重放；两边必须一模一样，
// 所以这里只用加减乘除、Math.sqrt、Math.floor、Math.round 和比较：它们在各家引擎里结果相同。
// Math.exp、Math.sin 这类末位可能不同，常数事先算好写成数字，锅形的点由服务算好发下来。

export const GRID = 256; // 锅底分成 256×256 格
export const SPAN = 1.15; // 格子铺满 [-SPAN, SPAN]²
export const CELL = (2 * SPAN) / GRID;
export const HZ = 120; // 每秒算 120 步
export const HOLD = 2; // 每 2 步取一次操作（每秒 60 个）
export const Q = 1000; // 操作取成 -1000..1000 的整数
export const MAX_DELTA = 334; // 相邻两个操作最多变这么多（两轴合起来），约 0.1 秒能从一头打到另一头

const WET_R = 0.18; // 黄油经过的地方，这个半径以内算涂上
const GRAVITY = 8;
const BOUNCE = 0.05;
const WALL_GAP = 1.2;
const FOLLOW = 0.11011822901197621; // 1 - exp(-14 / 120)：锅的倾斜跟上操作的快慢
const DAMPF = 0.9785663694822792; // exp(-2.6 / 120)：黄油的粘性
// 撞一下：锅上叠一个慢慢消失的倾斜（每步乘 KNOCK_KEEP），黄油顺着滑出去；撞之前 KNOCK_WARN 步定下方向、网页画预告
export const KNOCK_WARN = 72; // 0.6 秒
export let KNOCK_KEEP = 0.9459594689067654; // exp(-1 / (0.15 * 120))：0.15 秒消掉六成，撞完锅很快回到手上的倾斜
const KNOCK_LEAN = 3; // 力度 = 服务发的大小（默认 1）+ 锅当时歪的量 × 这个数
export function setKnockKeep(v: number) { KNOCK_KEEP = v; } // 只给调手感的脚本用
const REACH = WET_R + CELL * Math.SQRT1_2;
const REACH2 = REACH * REACH;

export type Pan = { rings: number[][]; inside: Uint8Array; n: number };
// 撞一下：第几步撞、往哪边撞多狠（叠到锅的倾斜上）。真正的方向在撞之前 0.6 秒按锅当时歪的方向定，见 Sim.tick
export type Jolt = { step: number; ix: number; iy: number };

// 锅边可以有好几圈：第一圈是外沿，后面的是锅底中间挖掉的洞。按行求和所有圈的交点（奇偶规则），填出锅底的格子
export function buildPan(rings: number[][]): Pan {
  const inside = new Uint8Array(GRID * GRID);
  const xs: number[] = [];
  let n = 0;
  for (let j = 0; j < GRID; j++) {
    const y = -SPAN + (j + 0.5) * CELL;
    xs.length = 0;
    for (const pts of rings) {
      const m = pts.length / 2;
      for (let i = 0, k = m - 1; i < m; k = i++) {
        const xi = pts[2 * i], yi = pts[2 * i + 1], xk = pts[2 * k], yk = pts[2 * k + 1];
        if (yi > y !== yk > y) xs.push(((xk - xi) * (y - yi)) / (yk - yi) + xi);
      }
    }
    xs.sort((a, b) => a - b);
    for (let q = 0; q + 1 < xs.length; q += 2) {
      for (let i = Math.max(0, Math.ceil((xs[q] + SPAN) / CELL - 0.5)); i < GRID && -SPAN + (i + 0.5) * CELL < xs[q + 1]; i++) {
        inside[j * GRID + i] = 1;
        n++;
      }
    }
  }
  return { rings, inside, n };
}

function insidePoly(x: number, y: number, rings: number[][]) {
  let ins = false;
  for (const pts of rings) {
    const m = pts.length / 2;
    for (let i = 0, k = m - 1; i < m; k = i++) {
      const xi = pts[2 * i], yi = pts[2 * i + 1], xk = pts[2 * k], yk = pts[2 * k + 1];
      if (yi > y !== yk > y && x < ((xk - xi) * (y - yi)) / (yk - yi) + xi) ins = !ins;
    }
  }
  return ins;
}

function closestOnEdge(x: number, y: number, rings: number[][], out: number[]) {
  let best = Infinity, bx = 0, by = 0;
  for (const pts of rings) {
    const m = pts.length / 2;
    for (let i = 0; i < m; i++) {
      const ax = pts[2 * i], ay = pts[2 * i + 1];
      const k = i + 1 === m ? 0 : i + 1;
      const dx = pts[2 * k] - ax, dy = pts[2 * k + 1] - ay, l2 = dx * dx + dy * dy;
      let t = l2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = ax + dx * t, py = ay + dy * t, d2 = (px - x) * (px - x) + (py - y) * (py - y);
      if (d2 < best) { best = d2; bx = px; by = py; }
    }
  }
  out[0] = bx; out[1] = by;
}

export class Sim {
  pan: Pan;
  covered: Uint8Array;
  painted = 0;
  x: number; y: number; vx = 0; vy = 0;
  tx = 0; ty = 0; // 锅现在的倾斜
  cx = 0; cy = 0; // 操作要的倾斜
  step = 0;
  jolts: Jolt[];
  ji = 0; // 下一个要撞的
  wi = 0; // 下一个要定方向的
  kx: number[] = []; ky: number[] = []; // 定下来的方向
  ex = 0; ey = 0; // 撞出来的倾斜，慢慢消失
  fresh: number[] | null; // 网页画图用：新涂上的格子
  lastJolt = -1; // 最近一次碰的步数，网页画抖动用
  private tmp = [0, 0];

  constructor(pan: Pan, start: [number, number], jolts: Jolt[], track = false) {
    this.pan = pan;
    this.covered = new Uint8Array(GRID * GRID);
    this.x = start[0];
    this.y = start[1];
    this.jolts = jolts;
    this.fresh = track ? [] : null;
    this.wet(this.x, this.y, this.x, this.y);
  }

  get done() { return this.painted >= this.pan.n; }

  // 每 HOLD 步调用一次，在这一步算之前
  setInput(ix: number, iy: number) { this.cx = ix / Q; this.cy = iy / Q; }

  private insideAt(x: number, y: number) {
    const i = Math.floor((x + SPAN) / CELL), j = Math.floor((y + SPAN) / CELL);
    return i >= 0 && j >= 0 && i < GRID && j < GRID && this.pan.inside[j * GRID + i] === 1;
  }

  private wet(ax: number, ay: number, bx: number, by: number) {
    const cov = this.covered, ins = this.pan.inside, fresh = this.fresh;
    const i0 = Math.max(0, Math.floor(((ax < bx ? ax : bx) - REACH + SPAN) / CELL));
    const i1 = Math.min(GRID - 1, Math.floor(((ax > bx ? ax : bx) + REACH + SPAN) / CELL));
    const j0 = Math.max(0, Math.floor(((ay < by ? ay : by) - REACH + SPAN) / CELL));
    const j1 = Math.min(GRID - 1, Math.floor(((ay > by ? ay : by) + REACH + SPAN) / CELL));
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    for (let j = j0; j <= j1; j++) {
      const y = -SPAN + (j + 0.5) * CELL;
      for (let i = i0; i <= i1; i++) {
        const k = j * GRID + i;
        if (cov[k]) continue;
        const x = -SPAN + (i + 0.5) * CELL;
        let t = l2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = ax + dx * t - x, ey = ay + dy * t - y;
        if (ex * ex + ey * ey > REACH2) continue;
        cov[k] = 1;
        if (ins[k]) { this.painted++; if (fresh) fresh.push(k); }
      }
    }
  }

  // 已经定下方向、还没撞的那一下（网页画预告）
  get warn() {
    return this.ji < this.wi ? { step: this.jolts[this.ji].step, x: this.kx[this.ji], y: this.ky[this.ji] } : null;
  }

  // 真正撞的方向（统计用）
  knocks(): Jolt[] { return this.kx.map((x, i) => ({ step: this.jolts[i].step, ix: x, iy: this.ky[i] })); }

  tick() {
    const js = this.jolts;
    while (this.wi < js.length && js[this.wi].step - KNOCK_WARN <= this.step) {
      // 原方向要是朝着锅正歪的那边（只会把黄油往锅边压，看不出来），翻到另一边，把黄油从锅边撞开；
      // 锅歪得越多，黄油被压得越紧，撞得也越狠：放平、歪一半、歪到底都推开 0.3–0.45 左右
      let x = js[this.wi].ix, y = js[this.wi].iy;
      const d = Math.sqrt(this.tx * this.tx + this.ty * this.ty);
      if (d > 0.15) {
        const nx = this.tx / d, ny = this.ty / d, dot = x * nx + y * ny;
        if (dot > 0) { x -= 2 * dot * nx; y -= 2 * dot * ny; }
      }
      const r = Math.sqrt(x * x + y * y);
      if (r > 0) { const f = (r + KNOCK_LEAN * d) / r; x *= f; y *= f; }
      this.kx.push(x); this.ky.push(y);
      this.wi++;
    }
    const j = js[this.ji];
    if (j && j.step === this.step) {
      this.ex += this.kx[this.ji]; this.ey += this.ky[this.ji];
      this.ji++;
      this.lastJolt = this.step;
    }
    this.ex *= KNOCK_KEEP; this.ey *= KNOCK_KEEP;
    this.tx += (this.cx - this.tx) * FOLLOW;
    this.ty += (this.cy - this.ty) * FOLLOW;
    const bx = this.x, by = this.y;
    this.vx = (this.vx + ((this.tx + this.ex) * GRAVITY) / HZ) * DAMPF;
    this.vy = (this.vy + ((this.ty + this.ey) * GRAVITY) / HZ) * DAMPF;
    let nx = this.x + this.vx / HZ, ny = this.y + this.vy / HZ;
    if (!this.insideAt(nx, ny)) {
      const pts = this.pan.rings, c = this.tmp;
      closestOnEdge(nx, ny, pts, c);
      let ux = c[0] - nx, uy = c[1] - ny;
      if (insidePoly(nx, ny, pts)) { ux = -ux; uy = -uy; }
      const ul = Math.sqrt(ux * ux + uy * uy);
      if (ul > 1e-9) { ux /= ul; uy /= ul; } else { const l = Math.sqrt(nx * nx + ny * ny) || 1; ux = -nx / l; uy = -ny / l; }
      nx = c[0] + ux * CELL * WALL_GAP;
      ny = c[1] + uy * CELL * WALL_GAP;
      const vn = this.vx * ux + this.vy * uy;
      if (vn < 0) { this.vx -= (1 + BOUNCE) * vn * ux; this.vy -= (1 + BOUNCE) * vn * uy; }
      if (!this.insideAt(nx, ny)) { nx = this.x; ny = this.y; }
    }
    this.x = nx; this.y = ny;
    this.wet(bx, by, nx, ny);
    this.step++;
  }
}

// 按交上来的操作重放，看每一下真正往哪边撞的（统计用，不做核对）
export function knocksFor(pan: Pan, start: [number, number], jolts: Jolt[], ops: ArrayLike<number>): Jolt[] {
  const sim = new Sim(pan, start, jolts);
  for (let k = 0; k < ops.length / 2 && !sim.done; k++) {
    sim.setInput(ops[2 * k], ops[2 * k + 1]);
    for (let s = 0; s < HOLD && !sim.done; s++) sim.tick();
  }
  return sim.knocks();
}

// 交上来的操作对不对：范围、限速、最后一个操作里正好涂满、没超过限时
export type ReplayResult = { ok: true; steps: number } | { ok: false; reason: string };

export function checkOps(ops: ArrayLike<number>): string | null {
  if (ops.length === 0 || ops.length % 2) return "操作的个数不对";
  let px = 0, py = 0;
  const lim2 = (MAX_DELTA + 2) * (MAX_DELTA + 2);
  for (let k = 0; k < ops.length; k += 2) {
    const x = ops[k], y = ops[k + 1];
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < -Q || x > Q || y < -Q || y > Q) return "操作超出范围";
    if (x * x + y * y > Q * Q + 1500) return "倾斜超过最大";
    const dx = x - px, dy = y - py;
    if (dx * dx + dy * dy > lim2) return "倾斜变得比网页允许的快";
    px = x; py = y;
  }
  return null;
}

export function replay(pan: Pan, start: [number, number], jolts: Jolt[], ops: ArrayLike<number>, limitSteps: number): ReplayResult {
  const bad = checkOps(ops);
  if (bad) return { ok: false, reason: bad };
  const total = ops.length / 2;
  const sim = new Sim(pan, start, jolts);
  for (let k = 0; k < total; k++) {
    sim.setInput(ops[2 * k], ops[2 * k + 1]);
    for (let s = 0; s < HOLD && !sim.done; s++) {
      if (sim.step >= limitSteps) return { ok: false, reason: "超过了这一锅的限时" };
      sim.tick();
    }
    if (sim.done) {
      if (k !== total - 1) return { ok: false, reason: "涂满以后还有多余的操作" };
      return { ok: true, steps: sim.step };
    }
  }
  return { ok: false, reason: "操作放完了还没涂满" };
}
