// HTTP + WebSocket。
// 红包里：网页从红包页里打开，hb.identity() 拿令牌交过来，服务认人、读红包、管预算、签凭证（hub.ts）。
// 试玩（只在本机开发模式）：名字自己填、能调参，不发钱。
// 环境变量：PORT、HOST（容器里 0.0.0.0）、DB、NODE_ENV=production（打包网页、不开发模式）、
//   SITE（红包站，默认 https://hb.lafi.sh；本机模拟器 http://127.0.0.1:8730）、PAGE（网页的来源，比如 https://butter.lafi.sh）、
//   JUDGE_ID（自己的判定器编号；本机模拟器是 test）、KEY_FILE（签凭证的私钥，没有就生成一把）、
//   STATS_KEY（统计数据要带 ?key=；没设时只有开发模式能看）
import index from "../../web/index.html";
import stats from "../../web/stats.html";
import { Auth, newNonce } from "./auth";
import { openDb } from "./db";
import { Run, sanitize, DEFAULTS } from "./game";
import { HongbaoInfos } from "./hongbao";
import { Hub, type Conn } from "./hub";
import { judgeBundle } from "./judge-bundle";
import { SHAPES, refSteps } from "./shapes";
import { loadOrCreateKey, Signer } from "./voucher";

const env = process.env;
const PORT = Number(env.PORT ?? 8795);
const DEV = env.NODE_ENV !== "production";
const STATS_KEY = env.STATS_KEY || "";
const SITE = (env.SITE || "https://hb.lafi.sh").replace(/\/$/, "");
const PAGE = (env.PAGE || "").replace(/\/$/, "");
const JUDGE_ID = env.JUDGE_ID || "";
const db = openDb(env.DB || new URL("../../data/butter.sqlite", import.meta.url).pathname);

// 签名钥匙：KEY_FILE（服务器上，没有就生成一把），本机默认 secrets/voucher.jwk
const keyFile = env.KEY_FILE || new URL("../../secrets/voucher.jwk", import.meta.url).pathname;
// 设了 PAGE 就要钥匙（还没有判定器编号时，也要先有公钥才能发布判定器）
const jwk = PAGE ? await loadOrCreateKey(keyFile) : null;
const signer = jwk ? new Signer(jwk) : null;
const HB = !!(signer && PAGE && JUDGE_ID);
if (!HB && !DEV) console.warn("没设 PAGE、JUDGE_ID：只能看到“到红包页里玩”，玩不了");

// 这份服务对应的判定器（公钥、网页地址换好，测试凭证重签），发布时从 <网页>/judge/ 取
const bundle = jwk ? await judgeBundle({ judgeDir: env.JUDGE_SRC || new URL("../../judge", import.meta.url).pathname, jwk, page: PAGE }).catch((e) => { console.error("判定器生成不了", e); return null; }) : null;
if (bundle) console.log(`判定器：${PAGE}/judge/judge.js 和 tests.json（钥匙 ${bundle.kid}）`);

const auth = HB ? new Auth({ site: SITE, page: PAGE, judge: JUDGE_ID }) : null;
// 本机模拟器的时间是假的（从 2026-10-24 12:00 北京时间开始走）：SIM_CLOCK 写它开始的时刻，截止按它算
const simOffset = DEV && env.SIM_CLOCK ? Date.now() - Date.parse(env.SIM_CLOCK) : 0;
const hub = HB ? new Hub({ db, infos: new HongbaoInfos(SITE), signer, judge: JUDGE_ID, now: () => Date.now() - simOffset }) : null;

// 先把每只锅的参考用时算好，开局时不用等
const t0 = performance.now();
for (const s of SHAPES) refSteps(s.id);
console.log(`参考用时算好了（${((performance.now() - t0) / 1000).toFixed(1)} 秒）：${SHAPES.map((s) => `${s.name} ${(refSteps(s.id) / 120).toFixed(1)}s`).join("，")}`);

type WsData = { conn: Conn | null; trial: Run | null; nonce: string | null; ua: string; tries: number; bucket: number; at: number };

/** 每条连接每秒最多 30 条消息（涂一锅只交几条），攒满 60 条；超了断开 */
function allow(d: WsData) {
  const now = Date.now();
  d.bucket = Math.min(60, d.bucket + ((now - d.at) / 1000) * 30);
  d.at = now;
  if (d.bucket < 1) return false;
  d.bucket -= 1;
  return true;
}

const js = (body: string) => new Response(body, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", "access-control-allow-origin": "*" } });

export const server = Bun.serve<WsData>({
  port: PORT,
  hostname: env.HOST || "127.0.0.1",
  development: DEV,
  routes: {
    "/": index,
    "/stats": stats,
    "/health": () => new Response("ok"),
    "/api/config": () => Response.json({ site: SITE, hb: HB, trial: DEV }),
    "/api/stats": (req: Request) => {
      const key = new URL(req.url).searchParams.get("key") || "";
      if (!DEV && !(STATS_KEY && key === STATS_KEY)) return new Response("没有这个页面", { status: 404 });
      return Response.json({ rows: db.recent(1000), refs: Object.fromEntries(SHAPES.map((s) => [s.id, { name: s.name, steps: refSteps(s.id) }])) });
    },
    "/api/defaults": () => Response.json(DEFAULTS),
    "/api/shapes": () => Response.json(SHAPES.map((s) => ({ id: s.id, name: s.name }))),
    // 排行榜（公开的：红包页的动态里本来就看得到谁领了多少）：开始页还没认人时先看
    "/api/board": (req: Request) => {
      const id = new URL(req.url).searchParams.get("hb") || "";
      if (!hub || !id || id.length > 64) return new Response("没有这个页面", { status: 404 });
      return Response.json({ board: hub.board(id), left: hub.leftKnown(id) }, { headers: { "access-control-allow-origin": "*", "cache-control": "no-store" } });
    },
    "/judge/judge.js": () => (bundle ? js(bundle.js) : new Response("没有判定器", { status: 404 })),
    "/judge/tests.json": () => (bundle ? new Response(bundle.tests, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-cache", "access-control-allow-origin": "*" } }) : new Response("没有判定器", { status: 404 })),
  },
  fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      // 线上只接自己网页来的连接
      const origin = req.headers.get("origin") || "";
      if (!DEV && origin !== PAGE) return new Response("不认识这个来源", { status: 403 });
      const ok = srv.upgrade(req, { data: { conn: null, trial: null, nonce: null, ua: (req.headers.get("user-agent") || "").slice(0, 200), tries: 0, bucket: 60, at: Date.now() } });
      return ok ? undefined : new Response("要用 WebSocket 连", { status: 400 });
    }
    return new Response("没有这个页面", { status: 404 });
  },
  websocket: {
    maxPayloadLength: 1 << 20,
    idleTimeout: 120,
    open(ws) {
      ws.send(JSON.stringify({ t: "welcome", hb: HB, trial: DEV }));
    },
    async message(ws, raw) {
      const d = ws.data;
      if (!allow(d)) return void ws.close(1008, "太快了");
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)); } catch { return; }
      const send = (m: Record<string, unknown>) => { ws.send(JSON.stringify(m)); };
      const run = d.conn ? hub?.runOf(d.conn) : d.trial;
      switch (msg.t) {
        // 红包里：要一个一次性的 nonce，拿它调 hb.identity()，把令牌交回来
        case "nonce": {
          if (!HB) return;
          d.nonce = newNonce();
          send({ t: "nonce", nonce: d.nonce });
          break;
        }
        case "auth": {
          if (!auth || !hub || d.conn || typeof msg.token !== "string") return;
          if (++d.tries > 5) return void ws.close(1008, "试太多次了");
          const nonce = d.nonce;
          d.nonce = null;
          const r = await auth.verify(msg.token, nonce);
          if ("why" in r) {
            console.log(`令牌没通过：${r.why}`);
            return send({ t: "deny", why: "身份核对没通过，请刷新网页再试", retry: true });
          }
          const conn: Conn = { send, close: () => ws.close(), ua: d.ua };
          d.conn = conn;
          await hub.hello(conn, r.claims);
          if (!conn.who) d.conn = null;
          break;
        }
        case "play": if (d.conn && hub) await hub.start(d.conn); break;
        case "claimed": if (d.conn && hub) hub.claimed(d.conn); break;
        // 试玩：只在本机开发模式
        case "start": {
          if (!DEV || d.conn) return;
          if (d.trial && !d.trial.over) d.trial.end("closed");
          const name = String(msg.name || "").trim().slice(0, 20) || "无名";
          d.trial = new Run(send, db, name, d.ua, sanitize(msg.settings));
          d.trial.start();
          break;
        }
        case "done": run?.onDone(msg); break;
        case "timeout": run?.timeout(run.cur, "client", msg); break;
        case "next": run?.next(); break;
        case "cashout": run?.end("cashout"); break;
      }
    },
    close(ws) {
      const d = ws.data;
      if (d.conn) hub?.gone(d.conn);
      d.trial?.end("closed");
    },
  },
});

console.log(`涂黄油：http://${server.hostname}:${server.port}/（${HB ? `红包站 ${SITE}，网页 ${PAGE}，判定器 ${JUDGE_ID}` : "没接红包站"}${DEV ? "，开发模式能试玩" : ""}）`);
