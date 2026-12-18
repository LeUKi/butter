// 把想要的倾斜（任意大小的两个数）变成交上去的整数：限到圆里、取整、再按限速收住。网页和脚本都走这里。
import { MAX_DELTA, Q } from "./sim";

export function quantize(gx: number, gy: number, prev: [number, number]): [number, number] {
  const m = Math.sqrt(gx * gx + gy * gy);
  if (m > 1) { gx /= m; gy /= m; }
  let x = Math.round(gx * Q), y = Math.round(gy * Q);
  let dx = x - prev[0], dy = y - prev[1];
  const d = Math.sqrt(dx * dx + dy * dy);
  if (d > MAX_DELTA) {
    dx = Math.trunc((dx * MAX_DELTA) / d);
    dy = Math.trunc((dy * MAX_DELTA) / d);
    x = prev[0] + dx; y = prev[1] + dy;
  }
  return [x, y];
}
