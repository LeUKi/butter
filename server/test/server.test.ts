// 连上真的服务，用脚本玩：太快交、照真实时间交、超时、领取并结束
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { greedy } from "../../core/bot";
import { quantize } from "../../core/input";
import { buildPan, HOLD, Sim } from "../../core/sim";

let url = "";
let stop: () => void;

beforeAll(async () => {
  process.env.PORT = "0";
  process.env.DB = join(mkdtempSync(join(tmpdir(), "butter-")), "t.sqlite");
  const mod = await import("../src/server");
  url = `ws://127.0.0.1:${mod.server.port}/ws`;
  stop = () => mod.server.stop(true);
});
afterAll(() => stop?.());

function client() {
  const ws = new WebSocket(url);
  const queue: Record<string, any>[] = [];
  const waiters: ((m: Record<string, any>) => void)[] = [];
  let lastAmt = { k: 0, v: 0 };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data as string);
    if (m.t === "amt") { lastAmt = m; return; }
    if (m.t === "welcome") return;
    const w = waiters.shift();
    if (w) w(m); else queue.push(m);
  };
  return {
    open: new Promise((r) => (ws.onopen = r)),
    send: (m: Record<string, unknown>) => ws.send(JSON.stringify(m)),
    next: () => new Promise<Record<string, any>>((r) => { const m = queue.shift(); if (m) r(m); else waiters.push(r); }),
    get amt() { return lastAmt; },
    close: () => ws.close(),
  };
}

function solve(m: Record<string, any>) {
  const sim = new Sim(buildPan(m.pts), m.start, m.jolts);
  const bot = greedy(), ops: number[] = [];
  let prev: [number, number] = [0, 0];
  while (!sim.done && sim.step < m.limitSteps) {
    if (sim.step % HOLD === 0) { prev = quantize(...bot(sim), prev); ops.push(...prev); sim.setInput(...prev); }
    sim.tick();
  }
  return { ops, steps: sim.step, done: sim.done };
}

const settings = { delayMs: 0, chances: 2, base: 100, cap: 100000, joltMag: 1.5, order: "ladder", dynamic: "on" };

test("太快交过不了；照真实时间交，按当时的金额记", async () => {
  const c = client();
  await c.open;
  c.send({ t: "start", name: "测试", settings });
  const p1 = await c.next();
  expect(p1.t).toBe("pan");
  const s1 = solve(p1);
  expect(s1.done).toBe(true);
  c.send({ t: "done", k: 0, ops: s1.ops, input: "bot" });
  expect(await c.next()).toMatchObject({ t: "bad", reason: "比真实时间还快", counted: false });

  c.send({ t: "next" });
  const p2 = await c.next();
  expect(p2.stage).toBe(1); // 没通过不进下一锅
  const s2 = solve(p2);
  await Bun.sleep((s2.steps / 120) * 1000 + 50);
  const k = c.amt.k, v = c.amt.v;
  c.send({ t: "done", k, ops: s2.ops, input: "bot" });
  const ok = await c.next();
  expect(ok.t).toBe("ok");
  expect(ok.amount).toBe(v);
  expect(ok.total).toBe(v);

  c.send({ t: "next" });
  const p3 = await c.next();
  expect(p3.stage).toBe(2);
  expect(p3.limitSteps).toBeLessThan(p2.limitSteps * 1.2); // 第二锅的限时按递减算（锅形不同，参考用时不同）
  c.send({ t: "timeout" });
  expect(await c.next()).toEqual({ t: "timeout", chances: 1 });
  c.send({ t: "next" });
  const p4 = await c.next();
  expect(p4.stage).toBe(2);
  expect(p4.shape).toBe(p3.shape); // 重来时锅形不变
  expect(p4.limitSteps).toBe(p3.limitSteps);
  c.send({ t: "cashout" });
  const over = await c.next();
  expect(over.t).toBe("over");
  expect(over.reason).toBe("cashout");
  expect(over.total).toBe(v);
  c.close();
}, 60000);

test("金额报早了不行", async () => {
  const c = client();
  await c.open;
  c.send({ t: "start", name: "测试", settings });
  const p = await c.next();
  const s = solve(p);
  await Bun.sleep((s.steps / 120) * 1000 + 50);
  c.send({ t: "done", k: c.amt.k + 3, ops: s.ops, input: "bot" });
  expect(await c.next()).toMatchObject({ t: "bad", reason: "金额对不上", counted: false });
  c.close();
}, 60000);

test("网络慢：交上来晚了 1.5 秒，照涂满那一刻看到的金额算", async () => {
  const c = client();
  await c.open;
  c.send({ t: "start", name: "测试", settings });
  const p = await c.next();
  const s = solve(p);
  await Bun.sleep((s.steps / 120) * 1000 + 50);
  const seen = { ...c.amt }; // 涂满那一刻网页上的金额
  await Bun.sleep(1500);
  c.send({ t: "done", k: seen.k, ops: s.ops, input: "bot" });
  expect(await c.next()).toMatchObject({ t: "ok", amount: seen.v });
  c.close();
}, 60000);

test("网络很慢：晚了 4 秒照样算，金额最多按基线", async () => {
  const c = client();
  await c.open;
  c.send({ t: "start", name: "测试", settings });
  const p = await c.next();
  const s = solve(p);
  await Bun.sleep((s.steps / 120) * 1000 + 4000);
  c.send({ t: "done", k: c.amt.k, ops: s.ops, input: "bot" }); // 报最新一档：晚了就不认，按涂满那一刻
  const m = await c.next();
  expect(m.t).toBe("ok");
  expect(m.amount).toBeLessThanOrEqual(100);
  if (m.late > 0) { expect(m.late).toBeGreaterThan(3000); expect(m.amount).toBe(100); }
  c.close();
}, 60000);

test("动态奖励关着：不推金额，每锅就是基线；每人最多空着是不限", async () => {
  const c = client();
  await c.open;
  c.send({ t: "start", name: "测试", settings: { ...settings, dynamic: "off", cap: 0 } });
  const p = await c.next();
  expect(p.dynamic).toBe(false);
  const s = solve(p);
  await Bun.sleep((s.steps / 120) * 1000 + 50);
  expect(c.amt).toEqual({ k: 0, v: 0 }); // 一条金额都没推
  c.send({ t: "done", k: 0, ops: s.ops, input: "bot" });
  expect(await c.next()).toMatchObject({ t: "ok", amount: 100, total: 100, capped: false });
  c.close();
}, 60000);
