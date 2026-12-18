import { expect, test } from "bun:test";
import { greedy } from "../../core/bot";
import { quantize } from "../../core/input";
import { buildPan, checkOps, HOLD, replay, Sim, type Jolt } from "../../core/sim";
import { coinTail, panStats } from "../../core/stats";
import { pickStart, refSteps, SHAPES, shapePoints } from "../src/shapes";

function play(shape: string, rot: number, jolts: Jolt[]) {
  const pan = buildPan(shapePoints(shape, rot));
  const sim = new Sim(pan, [0.1, -0.05], jolts, true);
  const bot = greedy(), ops: number[] = [];
  let prev: [number, number] = [0, 0];
  while (!sim.done && sim.step < 120 * 90) {
    if (sim.step % HOLD === 0) { prev = quantize(...bot(sim), prev); ops.push(...prev); sim.setInput(...prev); }
    sim.tick();
  }
  return { pan, sim, ops };
}

const jolts: Jolt[] = [{ step: 120, ix: 1.2, iy: -0.9 }, { step: 300, ix: -1.5, iy: 0.1 }, { step: 600, ix: 0, iy: 1.5 }];

test("重放和边玩边算一模一样", () => {
  for (const shape of ["circle", "flower", "bean"]) {
    const { pan, sim, ops } = play(shape, 0.7, jolts);
    expect(sim.done).toBe(true);
    const r = replay(pan, [0.1, -0.05], jolts, ops, 120 * 90);
    expect(r).toEqual({ ok: true, steps: sim.step });
  }
});

test("改过的操作过不了", () => {
  const { pan, ops } = play("square", 1.3, jolts);
  expect(replay(pan, [0.1, -0.05], jolts, ops.slice(0, -2), 120 * 90).ok).toBe(false); // 少了最后一个
  expect(replay(pan, [0.1, -0.05], jolts, [...ops, 0, 0], 120 * 90).ok).toBe(false); // 多了一个
  expect(replay(pan, [0.1, -0.05], [], ops, 120 * 90).ok).toBe(false); // 没有碰，路线就不对
  const fast = ops.slice(); fast[20] = 1000; fast[21] = 0; fast[22] = -1000; fast[23] = 0;
  expect(checkOps(fast)).toBe("倾斜变得比网页允许的快");
  expect(checkOps([2000, 0])).toBe("操作超出范围");
  const { sim } = play("square", 1.3, jolts);
  expect(replay(pan, [0.1, -0.05], jolts, ops, sim.step - 10)).toEqual({ ok: false, reason: "超过了这一锅的限时" });
});

test("网页的限速收得住", () => {
  let p: [number, number] = [0, 0];
  for (const [x, y] of [[1, 0], [-1, 0], [0, 5], [0.3, -0.2]]) {
    const q = quantize(x, y, p);
    expect(checkOps([...p, ...q])).toBeNull();
    p = q;
  }
});

test("脚本碰后马上纠正，量得出来", () => {
  const many: Jolt[] = [];
  for (let s = 120; s < 120 * 30; s += 150) many.push({ step: s, ix: 1.5 * Math.cos(s), iy: 1.5 * Math.sin(s) });
  let toward = 0, n = 0;
  for (const shape of ["circle", "square", "flower", "bean"]) {
    const { ops } = play(shape, 0.4, many);
    const st = panStats(ops, many);
    toward += st.toward; n += st.jolts;
  }
  expect(n).toBeGreaterThan(25);
  expect(toward / n).toBeGreaterThan(0.75); // 人是一半
});

test("抛硬币的概率", () => {
  expect(coinTail(22, 19)).toBeCloseTo(0.0004277, 6);
  expect(coinTail(66, 49)).toBeCloseTo(5.07e-5, 6);
  expect(coinTail(10, 0)).toBe(1);
});

test("凹的、带洞的锅：脚本涂得满，重放一致，洞里不算锅底", () => {
  for (const shape of ["ring", "horseshoe", "poop", "dingding", "bolt", "moon"]) {
    const pan = buildPan(shapePoints(shape, 0.5));
    const start = pickStart(pan, () => 0.3);
    const sim = new Sim(pan, start, jolts), bot = greedy(), ops: number[] = [];
    let prev: [number, number] = [0, 0];
    while (!sim.done && sim.step < 120 * 60) {
      if (sim.step % HOLD === 0) { prev = quantize(...bot(sim), prev); ops.push(...prev); sim.setInput(...prev); }
      sim.tick();
    }
    expect(sim.done).toBe(true);
    expect(replay(pan, start, jolts, ops, 120 * 60)).toEqual({ ok: true, steps: sim.step });
  }
  const ring = buildPan(shapePoints("ring", 0));
  expect(ring.inside[128 * 256 + 128]).toBe(0);
});

test("每只锅的参考用时都在 6 到 20 秒之间", () => {
  for (const s of SHAPES) {
    const sec = refSteps(s.id) / 120;
    expect(sec).toBeGreaterThan(6);
    expect(sec).toBeLessThan(20);
  }
}, 120_000); // 第一次跑没有缓存（data/refs.json），21 只锅要现算十几秒
