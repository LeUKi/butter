// 从一只锅的操作里量出来的数：只记进统计页，不用来判输赢
import { HOLD, Q, type Jolt } from "./sim";

export const EARLY = 4; // 碰后头 4 个操作（约 0.07 秒），人来不及反应

export type PanStats = {
  jolts: number; // 量得到的碰
  toward: number; // 其中碰后 0.07 秒内倾斜朝抵消方向变的
  halfRise: number | null; // 平均纠正量升到一半的时刻（秒）
  jerk: number; // 急变：倾斜每 1/60 秒的变化又变了多少，平均
  sat: number; // 打满：倾斜打到最大的时间占比
};

export function panStats(ops: ArrayLike<number>, jolts: Jolt[]): PanStats {
  const n = ops.length / 2;
  let jerk = 0, sat = 0;
  for (let k = 0; k < n; k++) {
    const x = ops[2 * k] / Q, y = ops[2 * k + 1] / Q;
    if (x * x + y * y > 0.98 * 0.98) sat++;
    if (k >= 2) {
      const ax = x - 2 * (ops[2 * k - 2] / Q) + ops[2 * k - 4] / Q;
      const ay = y - 2 * (ops[2 * k - 1] / Q) + ops[2 * k - 3] / Q;
      jerk += Math.sqrt(ax * ax + ay * ay);
    }
  }
  const rows: number[][] = [];
  for (const j of jolts) {
    const kj = j.step / HOLD + 1; // 碰之后的第一个操作
    if (kj < 1 || kj + 30 >= n) continue;
    const m = Math.sqrt(j.ix * j.ix + j.iy * j.iy) || 1, ux = j.ix / m, uy = j.iy / m;
    const bx = ops[2 * (kj - 1)] / Q, by = ops[2 * (kj - 1) + 1] / Q;
    const row: number[] = [];
    for (let k = 0; k <= 30; k++) row.push(-((ops[2 * (kj + k)] / Q - bx) * ux + (ops[2 * (kj + k) + 1] / Q - by) * uy));
    rows.push(row);
  }
  let toward = 0, counted = 0;
  for (const r of rows) {
    let e = 0;
    for (let k = 0; k < EARLY; k++) e += r[k];
    if (Math.abs(e) < 1e-9) continue;
    counted++;
    if (e > 0) toward++;
  }
  let halfRise: number | null = null;
  if (rows.length >= 3) {
    const avg = rows[0].map((_, k) => rows.reduce((a, r) => a + r[k], 0) / rows.length);
    const mx = Math.max(...avg);
    if (mx > 0.05) halfRise = (avg.findIndex((v) => v >= mx / 2) + 1) / 60;
  }
  return { jolts: counted, toward, halfRise, jerk: n ? jerk / n : 0, sat: n ? sat / n : 0 };
}

// 抛硬币时 n 次里至少 k 次正面的概率：人在碰后 0.07 秒内怎么动都和碰的方向无关，就是这个
export function coinTail(n: number, k: number): number {
  if (k <= 0) return 1;
  if (k > n) return 0;
  // 用对数算，n 到几千也不溢出
  let lc = 0; // log C(n, i)，从 i = 0 开始
  const logs: number[] = [];
  for (let i = 0; i <= n; i++) {
    if (i > 0) lc += Math.log((n - i + 1) / i);
    logs.push(lc);
  }
  const top = Math.max(...logs.slice(k));
  let s = 0;
  for (let i = k; i <= n; i++) s += Math.exp(logs[i] - top);
  return Math.exp(top + Math.log(s) - n * Math.LN2);
}
