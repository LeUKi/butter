// 贪心脚本：朝“近、而且在前方”的没涂到的格子全力倾斜。服务拿它跑每只锅的参考用时，网页拿它做“用脚本玩”测试。
// “近”按绕着锅边走的路程算（粗格子上找最短路），看不见目标时先朝路上能看见的最远一格去，凹进去的锅也不会顶在墙上不动。
import { CELL, GRID, type Pan, type Sim, SPAN } from "./sim";

const C = 64; // 粗格子：64×64，每格是 4×4 个细格子
const F = GRID / C;
const CC = (2 * SPAN) / C;
const navCache = new WeakMap<Pan, Uint8Array>();
function nav(pan: Pan) {
  let ok = navCache.get(pan);
  if (!ok) {
    ok = new Uint8Array(C * C);
    for (let k = 0; k < pan.inside.length; k++) if (pan.inside[k]) ok[Math.floor(Math.floor(k / GRID) / F) * C + Math.floor((k % GRID) / F)] = 1;
    navCache.set(pan, ok);
  }
  return ok;
}
const cellOf = (x: number, y: number) => {
  const i = Math.min(C - 1, Math.max(0, Math.floor((x + SPAN) / CC))), j = Math.min(C - 1, Math.max(0, Math.floor((y + SPAN) / CC)));
  return j * C + i;
};
const centerX = (c: number) => -SPAN + ((c % C) + 0.5) * CC;
const centerY = (c: number) => -SPAN + (Math.floor(c / C) + 0.5) * CC;

// 粗格子上的最短路（直走 1、斜走 1.414）
const NB = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
function paths(ok: Uint8Array, from: number, dist: Float64Array, prev: Int32Array) {
  dist.fill(Infinity); prev.fill(-1);
  dist[from] = 0;
  const heap: number[] = [from];
  const less = (a: number, b: number) => dist[heap[a]] < dist[heap[b]];
  while (heap.length) {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && less(l, m)) m = l;
        if (r < heap.length && less(r, m)) m = r;
        if (m === i) break;
        [heap[i], heap[m]] = [heap[m], heap[i]]; i = m;
      }
    }
    const ti = top % C, tj = Math.floor(top / C), d0 = dist[top];
    for (const [di, dj, w] of NB) {
      const i = ti + di, j = tj + dj;
      if (i < 0 || j < 0 || i >= C || j >= C) continue;
      const n = j * C + i;
      if (!ok[n] || d0 + w >= dist[n]) continue;
      // 斜着走不能穿过两个都在锅外的角
      if (di && dj && !ok[tj * C + i] && !ok[j * C + ti]) continue;
      const seen = dist[n] !== Infinity;
      dist[n] = d0 + w; prev[n] = top;
      if (!seen) heap.push(n);
      for (let c = seen ? heap.indexOf(n) : heap.length - 1; c > 0;) {
        const p = (c - 1) >> 1;
        if (!less(c, p)) break;
        [heap[c], heap[p]] = [heap[p], heap[c]]; c = p;
      }
    }
  }
}

// 两点之间的直线全在锅底上
function clear(pan: Pan, ax: number, ay: number, bx: number, by: number) {
  const len = Math.hypot(bx - ax, by - ay), n = Math.ceil(len / CELL);
  for (let s = 1; s <= n; s++) {
    const x = ax + ((bx - ax) * s) / n, y = ay + ((by - ay) * s) / n;
    const i = Math.floor((x + SPAN) / CELL), j = Math.floor((y + SPAN) / CELL);
    if (i < 0 || j < 0 || i >= GRID || j >= GRID || !pan.inside[j * GRID + i]) return false;
  }
  return true;
}

export function greedy() {
  let target: { k: number; x: number; y: number } | null = null;
  let aim: [number, number] = [0, 0];
  let nextPick = 0;
  const dist = new Float64Array(C * C), prev = new Int32Array(C * C);
  return (sim: Sim): [number, number] => {
    const t = sim.step / 120;
    const cov = sim.covered, ins = sim.pan.inside, ok = nav(sim.pan);
    if (t >= nextPick || !target || cov[target.k]) {
      nextPick = t + 0.05;
      const from = cellOf(sim.x, sim.y);
      paths(ok, from, dist, prev);
      let best = Infinity;
      target = null;
      const sp = Math.hypot(sim.vx, sim.vy) || 1;
      for (let k = 0; k < cov.length; k++) {
        if (!ins[k] || cov[k]) continue;
        const i = k % GRID, j = Math.floor(k / GRID);
        const x = -SPAN + (i + 0.5) * CELL, y = -SPAN + (j + 0.5) * CELL;
        const dx = x - sim.x, dy = y - sim.y, e = Math.hypot(dx, dy);
        const g = dist[Math.floor(j / F) * C + Math.floor(i / F)];
        const d = Math.max(e, (g - 1) * CC);
        const back = (dx * sim.vx + dy * sim.vy) / (e * sp + 1e-9);
        const cost = d * (1.6 - 0.6 * back);
        if (cost < best) { best = cost; target = { k, x, y }; }
      }
      if (!target) return [0, 0];
      aim = [target.x, target.y];
      if (!clear(sim.pan, sim.x, sim.y, target.x, target.y)) {
        // 沿最短路往回找，取能直线走到的最远一格
        const chain: number[] = [];
        for (let c = cellOf(target.x, target.y); c >= 0 && c !== from; c = prev[c]) chain.push(c);
        for (const c of chain) {
          if (clear(sim.pan, sim.x, sim.y, centerX(c), centerY(c))) { aim = [centerX(c), centerY(c)]; break; }
        }
        if (aim[0] === target.x && aim[1] === target.y && chain.length) { const c = chain[chain.length - 1]; aim = [centerX(c), centerY(c)]; }
      }
    }
    const dx = aim[0] - sim.x, dy = aim[1] - sim.y, d = Math.hypot(dx, dy) || 1;
    const want = Math.min(3, 2.2 * Math.sqrt(d) + 0.6);
    return [(dx / d) * want - sim.vx, (dy / d) * want - sim.vy].map((v) => v * 2) as [number, number];
  };
}
