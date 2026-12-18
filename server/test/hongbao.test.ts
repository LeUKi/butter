// 红包里的一局（hub.ts）：预算分完就停、凭证判定器认、断线算超时、回来接着玩、重启接上、范围外挡住
import { expect, test } from "bun:test";
import { greedy } from "../../core/bot";
import { quantize } from "../../core/input";
import { buildPan, HOLD, HZ, Sim } from "../../core/sim";
import type { PageClaims } from "../src/auth";
import { openDb } from "../src/db";
import { HongbaoInfos, type HongbaoInfo } from "../src/hongbao";
import { Hub, type Conn } from "../src/hub";
import { judgeBundle } from "../src/judge-bundle";
import { Signer, type Jwk } from "../src/voucher";

const OPENED = "2026-12-09T02:00:00.000Z";
const info = (id: string, o: Partial<HongbaoInfo> = {}): HongbaoInfo => ({
  id, status: "active", paused: false, sender: "1", judge: { id: "j1", version: 1 },
  params: { base: 50, chances: 2, dynamic: false, difficulty: "easy", order: "random" },
  unit: "LDC", step: "0.01", units: { pool: 1000, unclaimed: 1000 }, openedAt: OPENED, deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
  scope: null, ...o,
});

async function setup(hbs: HongbaoInfo[]) {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk: Jwk = { ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), kid: "b1" };
  const fake = (async (url: string) => {
    const h = hbs.find((x) => url.endsWith(`/api/hongbao/${x.id}`));
    return h ? Response.json(h) : new Response("", { status: 404 });
  }) as unknown as typeof fetch;
  const db = openDb(":memory:");
  const infos = new HongbaoInfos("https://site", { fetch: fake });
  const hub = new Hub({ db, infos, signer: new Signer(jwk), judge: "j1" });
  return { db, infos, hub, jwk };
}

function conn() {
  const got: Record<string, any>[] = [];
  const waiters: [string, (m: Record<string, any>) => void][] = [];
  const c: Conn & { got: typeof got; wait: (t: string) => Promise<Record<string, any>>; closed: boolean } = {
    ua: "test", got, closed: false,
    send(m) {
      got.push(m);
      const i = waiters.findIndex(([t]) => t === m.t);
      if (i >= 0) waiters.splice(i, 1)[0][1](m);
    },
    close() { c.closed = true; },
    wait(t) {
      const i = got.findIndex((m) => m.t === t);
      if (i >= 0) return Promise.resolve(got.splice(i, 1)[0]);
      return new Promise((r) => waiters.push([t, (m) => { got.splice(got.indexOf(m), 1); r(m); }]));
    },
  };
  return c;
}

const claims = (sub: string, hongbao: string, o: Partial<PageClaims> = {}): PageClaims =>
  ({ iss: "https://site", aud: "https://page", sub, username: `u${sub}`, level: 2, hongbao, sender: "1", judge: "j1", iat: 0, exp: 0, ...o });

/** 照真实时间把这一锅涂满 */
async function fill(pan: Record<string, any>) {
  const sim = new Sim(buildPan(pan.pts), pan.start, pan.jolts);
  const bot = greedy(), ops: number[] = [];
  let prev: [number, number] = [0, 0];
  while (!sim.done && sim.step < pan.limitSteps) {
    if (sim.step % HOLD === 0) { prev = quantize(...bot(sim), prev); ops.push(...prev); sim.setInput(...prev); }
    sim.tick();
  }
  expect(sim.done).toBe(true);
  await Bun.sleep(pan.delayMs + (sim.step / HZ) * 1000 + 100);
  return { t: "done", k: 0, ops, input: "bot" };
}

test("预算分完就停，签的凭证判定器认", async () => {
  const h = info("h1", { units: { pool: 50, unclaimed: 50 } });
  const { hub, jwk } = await setup([h]);
  const a = conn();
  await hub.hello(a, claims("10000", "h1"));
  const hello = await a.wait("hello");
  expect(hello.left).toBe(50);
  expect(hello.run).toBeNull();
  await hub.start(a);
  const pan = await a.wait("pan");
  hub.runOf(a)!.onDone(await fill(pan));
  const ok = await a.wait("ok");
  expect(ok.amount).toBe(50);
  expect(ok.ends).toBe("empty");
  const over = await a.wait("over");
  expect(over.reason).toBe("empty");
  expect(over.total).toBe(50);
  expect(over.voucher).toMatch(/^v1\.\d+\.10000\.50\.b1\./);

  // 判定器（换上这把钥匙的）认这张凭证
  const b = await judgeBundle({ judgeDir: new URL("../../judge", import.meta.url).pathname, jwk, page: "https://butter.example/" });
  const file = `${import.meta.dir}/.judge-${crypto.randomUUID()}.mjs`;
  await Bun.write(file, b.js);
  try {
    const mod = await import(file);
    const verdict = await mod.judge(
      { input: over.voucher, user: { id: 10000 }, hongbao: { openedAt: Date.parse(OPENED), unclaimed: 50, unit: "LDC" }, params: {} },
      { money: { format: (v: number) => (v / 100).toFixed(2) } },
    );
    expect(verdict).toMatchObject({ add: 50, settle: true });
    const other = await mod.judge(
      { input: over.voucher, user: { id: 10001 }, hongbao: { openedAt: Date.parse(OPENED), unclaimed: 50, unit: "LDC" }, params: {} },
      { money: { format: (v: number) => (v / 100).toFixed(2) } },
    );
    expect(other.add).toBeUndefined();
  } finally {
    await Bun.file(file).delete();
  }

  // 后来的人：游戏里分完了，开不了；排行榜上有前面那个人，还没领
  const c = conn();
  await hub.hello(c, claims("10001", "h1"));
  const h2 = await c.wait("hello");
  expect(h2.why).toBe("empty");
  expect(h2.board).toEqual([{ id: "10000", name: "u10000", total: 50, pans: 1, state: "unclaimed" }]);
  await hub.start(c);
  expect((await c.wait("closed")).why).toBe("empty");

  // 他自己回来：再说一遍结果，凭证还是那张
  const a2 = conn();
  await hub.hello(a2, claims("10000", "h1"));
  expect((await a2.wait("hello")).run.voucher).toBe(over.voucher);
  await hub.start(a2);
  expect((await a2.wait("over")).voucher).toBe(over.voucher);
  // 网页报来领到了：排行榜上写已领，连着的人都收到
  hub.claimed(a2);
  expect((await c.wait("left")).board[0].state).toBe("claimed");
  hub.stop();
}, 30_000);

test("断线算超时，回来接着玩同一只锅；别的网页接过去，这边断开；重启接上", async () => {
  const h = info("h2");
  const { hub, db, infos, jwk } = await setup([h]);
  const a = conn();
  await hub.hello(a, claims("10000", "h2"));
  await hub.start(a);
  const pan = await a.wait("pan");
  hub.gone(a);
  expect(db.run("h2", "10000")).toMatchObject({ state: "playing", chances: 1 });

  const a2 = conn();
  await hub.hello(a2, claims("10000", "h2"));
  expect((await a2.wait("hello")).run).toMatchObject({ state: "playing", chances: 1 });
  await hub.start(a2);
  const again = await a2.wait("pan");
  expect(again.shape).toBe(pan.shape);
  expect(again.chances).toBe(1);

  // 又开了一个网页：那边这锅算超时（机会用完，结束），这边断开
  const a3 = conn();
  await hub.hello(a3, claims("10000", "h2"));
  await hub.start(a3);
  expect(a2.closed).toBe(true);
  expect(a2.got.some((m) => m.t === "elsewhere")).toBe(true);
  const over = await a3.wait("over");
  expect(over.reason).toBe("chances");
  expect(over.voucher).toBeUndefined(); // 没有奖励的不签
  hub.stop();

  // 重启：新的 Hub 用同一个数据库，另一个人玩到一半
  const b = conn();
  const hub2 = new Hub({ db, infos, signer: new Signer(jwk), judge: "j1" });
  await hub2.hello(b, claims("10002", "h2"));
  await hub2.start(b);
  const p1 = await b.wait("pan");
  hub2.gone(b);
  hub2.stop();
  const hub3 = new Hub({ db, infos, signer: new Signer(jwk), judge: "j1" });
  const b2 = conn();
  await hub3.hello(b2, claims("10002", "h2"));
  await hub3.start(b2);
  const p2 = await b2.wait("pan");
  expect(p2.shape).toBe(p1.shape);
  expect(p2.chances).toBe(1);
  hub3.stop();
});

test("挡在门口：不在范围、不是这个判定器、没有这个红包；快截止开不了", async () => {
  const { hub } = await setup([
    info("h3", { scope: { levels: [3], users: [{ username: "U7" }] } }),
    info("h4", { judge: { id: "other", version: 1 } }),
    info("h5", { deadlineAt: new Date(Date.now() + 60_000).toISOString() }),
  ]);
  const deny = async (sub: string, id: string) => { const c = conn(); await hub.hello(c, claims(sub, id)); return c.got[0]; };
  expect(await deny("1", "h3")).toMatchObject({ t: "deny", why: "你不在这个红包的领取范围内" });
  expect((await deny("7", "h3")).t).toBe("hello");
  expect((await deny("1", "h4")).why).toBe("这个红包没有用涂黄油的判定器");
  expect((await deny("1", "nope")).why).toBe("没有这个红包");
  const c = conn();
  await hub.hello(c, claims("1", "h5"));
  expect((await c.wait("hello")).why).toBe("closing");
  await hub.start(c);
  expect((await c.wait("closed")).why).toBe("closing");
  hub.stop();
});
