// 一个人的一局：发锅、推金额、核对、记钱、超时扣机会。钱记到哪、能不能接着开锅由 RunHost 管：
// 试玩（本机开发）全给；红包里按每人最多、游戏里还剩封顶，每次变了都存，结束时签凭证（server/src/hub.ts）。
import { buildPan, HOLD, HZ, knocksFor, replay, type Jolt, type Pan } from "../../core/sim";
import { panStats } from "../../core/stats";
import type { Db } from "./db";
import { pickRot, pickStart, refSteps, SHAPES, shapePoints, TIERS, tierOf } from "./shapes";

export const TICK_MS = 250; // 金额每 0.25 秒推一次
// 涂满那一刻网页显示的金额：网页收到金额要走一趟网络，交上来又要走一趟。按“涂满那一刻”（开始计时 + 涂了多久）算，
// 不按服务收到的时间算，网络慢就不会冤枉人。报上来的档早于那一刻 2 秒以上、晚于那一刻 1 秒以上的，按边上那一档算，不判不通过。
const EARLY_TICKS = 8;
const LATE_TICKS = 4;
// 交上来比涂满那一刻晚这么多（网络慢、网页停过）：照样算涂满、不扣机会，但金额最多按基线。
// 晚很多只能说明网页比真实时间走得慢，慢放的网页能先看到后面的金额、挑高的那一刻涂满，所以不给高过基线的
const LATE_MS = 3000;
// 限时过后再等这么久还没交，才按超时算：卡着最后几秒涂满又碰上网络慢，也收得到
const WAIT_MS = 15000;

export type Settings = {
  difficulty: "easy" | "hard";
  order: "ladder" | "random";
  chances: number;
  base: number; // 每锅奖励基线，分
  dynamic: "on" | "off"; // 动态奖励：开着金额在基线上下跳，关了每锅就是基线
  cap: number; // 每人最多，分；0 是不限
  easyFactor: number; // 限时 = 参考用时 × 倍数 × 递减^(第几锅-1)，两档各一套
  hardFactor: number;
  easyDecay: number;
  hardDecay: number;
  joltMag: number; // 撞一下锅多歪（叠在倾斜上，再加上锅当时歪的量 × 3；最大倾斜是 1）
  joltGapLo: number; // 隔多久撞一次（秒）
  joltGapHi: number;
  amtLo: number; // 金额在每锅奖励的几倍之间跳
  amtHi: number;
  amtVol: number; // 跳得多猛
  amtJump: number; // 每 0.25 秒突然跳一下的机会
  delayMs: number; // 锅出来以后多久开始计时
  only: string; // 测试用：只出这一种锅，空的是不限
};

export const DEFAULTS: Settings = {
  difficulty: "easy", order: "random", chances: 2, base: 50, dynamic: "on", cap: 0,
  easyFactor: 3, hardFactor: 2.4, easyDecay: 0.9, hardDecay: 0.87,
  joltMag: 1, joltGapLo: 3, joltGapHi: 5,
  amtLo: 0.3, amtHi: 2, amtVol: 0.6, amtJump: 0.04, delayMs: 1500, only: "",
};

const RANGES: Record<keyof Settings, [number, number] | string[]> = {
  difficulty: ["easy", "hard"], order: ["ladder", "random"], chances: [1, 9], base: [1, 100000], dynamic: ["on", "off"], cap: [0, 10000000],
  easyFactor: [1, 10], hardFactor: [1, 10], easyDecay: [0.5, 1], hardDecay: [0.5, 1], joltMag: [0, 3], joltGapLo: [0.3, 10], joltGapHi: [0.3, 10],
  amtLo: [0.05, 1], amtHi: [1, 10], amtVol: [0, 3], amtJump: [0, 0.5], delayMs: [0, 5000], only: ["", ...SHAPES.map((x) => x.id)],
};

export function sanitize(input: unknown): Settings {
  const s = { ...DEFAULTS } as Record<string, unknown>;
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  for (const [k, r] of Object.entries(RANGES)) {
    const v = src[k];
    if (typeof r[0] === "string") { if ((r as string[]).includes(v as string)) s[k] = v; }
    else if (typeof v === "number" && Number.isFinite(v)) s[k] = Math.min(r[1] as number, Math.max(r[0] as number, v));
  }
  if ((s.joltGapHi as number) < (s.joltGapLo as number)) s.joltGapHi = s.joltGapLo;
  s.chances = Math.round(s.chances as number);
  s.base = Math.round(s.base as number);
  s.cap = Math.round(s.cap as number);
  return s as Settings;
}

function gauss() { return Math.sqrt(-2 * Math.log(Math.random() + 1e-12)) * Math.cos(2 * Math.PI * Math.random()); }

type PanState = {
  stage: number; shape: string; shapeName: string; pts: number[][]; pan: Pan; start: [number, number]; jolts: Jolt[];
  limitSteps: number; refSteps: number; sentAt: number; startAt: number;
  ticks: number[]; logM: number; timer: ReturnType<typeof setTimeout> | null; ender: ReturnType<typeof setTimeout> | null; ended: boolean;
};

type Send = (msg: Record<string, unknown>) => void;

export type EndReason = "cashout" | "chances" | "cap" | "empty" | "closing" | "ended" | "closed";
export type DoneItem = { stage: number; shape: string; result: string; amount: number; seconds: number };

export interface RunHost {
  /** 核对没通过也扣一次机会（红包里）；试玩不扣 */
  strict: boolean;
  /** 记到统计里的红包编号、LINUX DO ID */
  tag: { hongbao: string; userId: string };
  /** 涂满一锅，按每人最多封顶以后的金额；回实际记上的（游戏里还剩不够时少给） */
  credit(run: Run, amount: number): number;
  /** 不能再开锅了就回原因 */
  blocked(run: Run): EndReason | null;
  /** 变了就存 */
  save(run: Run): void;
  /** 结束时（签凭证）；回的内容跟着 over 一起发给网页 */
  finish(run: Run): Promise<Record<string, unknown>>;
}

export const TRIAL_HOST: RunHost = {
  strict: false, tag: { hongbao: "", userId: "" },
  credit: (_run, amount) => amount, blocked: () => null, save: () => {}, finish: async () => ({}),
};

export type RunSaved = { id: string; total: number; chances: number; stage: number; last: Run["last"]; shape: string | null; used: string[]; done: DoneItem[]; over: boolean; reason: EndReason | null; extra: Record<string, unknown> };

export class Run {
  id: string = crypto.randomUUID();
  stage = 1;
  chances: number;
  total = 0;
  cur: PanState | null = null;
  last: "ok" | "timeout" | "bad" | null = null;
  over = false;
  reason: EndReason | null = null;
  /** 结束时 finish 回的（凭证），断线回来再发一遍 */
  extra: Record<string, unknown> = {};
  done: DoneItem[] = [];
  private send: Send;
  private lastShape: string | null = null;

  constructor(send: Send, private db: Db, readonly player: string, readonly ua: string, readonly settings: Settings, private host: RunHost = TRIAL_HOST) {
    this.send = send;
    this.chances = settings.chances;
  }

  /** 接上存下来的（断线、重启以后） */
  static restore(saved: RunSaved, db: Db, player: string, ua: string, settings: Settings, host: RunHost) {
    const r = new Run(() => {}, db, player, ua, settings, host);
    Object.assign(r, { id: saved.id, total: saved.total, chances: saved.chances, stage: saved.stage, last: saved.last, over: saved.over, reason: saved.reason, extra: saved.extra, done: saved.done });
    r.lastShape = saved.shape;
    r.used = new Set(saved.used);
    return r;
  }

  saved(): RunSaved {
    return { id: this.id, total: this.total, chances: this.chances, stage: this.stage, last: this.last, shape: this.cur?.shape ?? this.lastShape, used: [...this.used], done: this.done, over: this.over, reason: this.reason, extra: this.extra };
  }

  /** 换一条连接（断线回来）；null 是断开：正在涂的那锅算超时 */
  attach(send: Send | null) {
    if (send) { this.send = send; return; }
    this.send = () => {};
    if (this.cur && !this.cur.ended && !this.over) this.timeout(this.cur, "closed");
  }

  /** 开始，或者接着玩：结束了就再说一遍结果 */
  start() {
    if (this.over) return this.sendOver();
    if (this.cur && !this.cur.ended) return;
    if (!this.cur && !this.lastShape && this.done.length === 0) {
      const why = this.host.blocked(this);
      if (why) return this.end(why);
      this.host.save(this);
      return this.newPan();
    }
    this.next();
  }

  private limitFor(ref: number) {
    const s = this.settings, hard = s.difficulty === "hard";
    const f = hard ? s.hardFactor : s.easyFactor, d = hard ? s.hardDecay : s.easyDecay;
    return Math.max(HZ * 2, Math.round(ref * f * d ** (this.stage - 1)));
  }

  // 由易到难：按第几锅定档，档里随机抽，这一局抽过的先不抽；随机：全部里抽，不和上一锅一样
  private used = new Set<string>();
  private pickShape() {
    if (this.settings.only) return this.settings.only;
    const all = SHAPES.map((x) => x.id);
    const prev = this.cur?.shape ?? this.lastShape;
    let pool = this.settings.order === "ladder" ? TIERS[tierOf(this.stage)] : all.filter((id) => id !== prev);
    if (this.settings.order === "ladder") {
      const fresh = pool.filter((id) => !this.used.has(id));
      if (fresh.length) pool = fresh;
    }
    const id = pool[Math.floor(Math.random() * pool.length)];
    this.used.add(id);
    return id;
  }

  private newPan() {
    const s = this.settings;
    // 重来这一锅时锅形不变，朝向、起点、撞和金额重新抽
    const prev = this.cur?.shape ?? this.lastShape;
    const again = prev && this.last !== "ok" && this.last !== null ? prev : null;
    const shape = again ?? this.pickShape();
    const pts = shapePoints(shape, pickRot(shape));
    const pan = buildPan(pts);
    const start = pickStart(pan);
    const ref = refSteps(shape), limitSteps = this.limitFor(ref);
    const jolts: Jolt[] = [];
    if (s.joltMag > 0) {
      let t = 2 + Math.random() * 1.5;
      while (t * HZ < limitSteps) {
        const a = Math.random() * Math.PI * 2;
        jolts.push({ step: Math.round((t * HZ) / HOLD) * HOLD, ix: Math.round(s.joltMag * Math.cos(a) * 1e6) / 1e6, iy: Math.round(s.joltMag * Math.sin(a) * 1e6) / 1e6 });
        t += s.joltGapLo + Math.random() * (s.joltGapHi - s.joltGapLo);
      }
    }
    const now = Date.now();
    const p: PanState = {
      stage: this.stage, shape, shapeName: SHAPES.find((x) => x.id === shape)!.name, pts, pan, start, jolts,
      limitSteps, refSteps: ref, sentAt: now, startAt: now + s.delayMs,
      ticks: [], logM: Math.max(Math.log(s.amtLo), Math.min(Math.log(s.amtHi), gauss() * 0.25)), timer: null, ender: null, ended: false,
    };
    this.cur = p;
    this.send({
      t: "pan", stage: this.stage, shape, shapeName: p.shapeName, pts, start, jolts, limitSteps, delayMs: s.delayMs,
      chances: this.chances, total: this.total, cap: s.cap, base: s.base,
      dynamic: s.dynamic === "on",
      amtLo: s.dynamic === "on" ? Math.max(1, Math.round(s.base * s.amtLo)) : s.base, amtHi: s.dynamic === "on" ? Math.round(s.base * s.amtHi) : s.base, tickMs: TICK_MS,
    });
    // 到点开始推金额；限时过后再等 2 秒还没交，算超时
    // 动态奖励关着就不推：金额一直是基线
    if (s.dynamic === "on") {
      p.timer = setTimeout(() => {
        this.pushAmount(p);
        p.timer = setInterval(() => this.pushAmount(p), TICK_MS);
      }, s.delayMs);
    }
    p.ender = setTimeout(() => this.timeout(p, "server"), s.delayMs + (limitSteps / HZ) * 1000 + WAIT_MS);
  }

  private value(p: PanState, k: number) {
    const s = this.settings, dt = TICK_MS / 1000;
    if (s.dynamic === "off") return s.base;
    while (p.ticks.length <= k) {
      // 对数上的随机游走，慢慢回到 1 倍，偶尔突然跳一下
      let L = p.logM;
      L += -0.6 * L * dt + s.amtVol * Math.sqrt(dt) * gauss();
      if (Math.random() < s.amtJump) L += (Math.random() < 0.5 ? -1 : 1) * (0.35 + Math.random() * 0.35);
      L = Math.max(Math.log(s.amtLo), Math.min(Math.log(s.amtHi), L));
      p.logM = L;
      p.ticks.push(Math.max(1, Math.round(s.base * Math.exp(L))));
    }
    return p.ticks[k];
  }

  private pushAmount(p: PanState) {
    if (p.ended) return;
    const k = Math.max(0, Math.floor((Date.now() - p.startAt) / TICK_MS));
    this.send({ t: "amt", k, v: this.value(p, k) });
  }

  private stop(p: PanState) {
    p.ended = true;
    if (p.timer) clearInterval(p.timer as ReturnType<typeof setInterval>);
    if (p.ender) clearTimeout(p.ender);
  }

  private record(p: PanState, result: string, extra: Partial<Record<string, unknown>> & { ops?: number[]; input?: string; noevent?: number; reason?: string; late?: number }) {
    const ops = extra.ops ?? [];
    const st = ops.length ? panStats(ops, knocksFor(p.pan, p.start, p.jolts, ops)) : { jolts: 0, toward: 0, halfRise: null, jerk: 0, sat: 0 };
    this.db.add({
      run_id: this.id, player: this.player, at: Date.now(), input: extra.input ?? "", ua: this.ua,
      shape: p.shape, stage: p.stage, difficulty: this.settings.difficulty, limit_steps: p.limitSteps, ref_steps: p.refSteps,
      result, reason: extra.reason ?? "", steps: (extra.steps as number) ?? 0, amount: (extra.amount as number) ?? 0, tick: (extra.tick as number) ?? -1,
      jolts_n: st.jolts, toward: st.toward, half_rise: st.halfRise, jerk: st.jerk, sat: st.sat,
      noevent: extra.noevent ?? 0, samples: ops.length / 2, settings: JSON.stringify(this.settings),
      ops: ops.length ? new Uint8Array(new Int16Array(ops).buffer) : null, jolts: JSON.stringify(p.jolts),
      hongbao: this.host.tag.hongbao, user_id: this.host.tag.userId, late_ms: extra.late ?? null,
    });
    return st;
  }

  // 网页涂满时交上来：{ k: 当时显示的金额档, ops: 操作, input: 用的哪种操作, noevent: 没有输入事件却在变的操作数 }
  onDone(msg: Record<string, unknown>) {
    const p = this.cur;
    if (!p || p.ended || this.over) return;
    const recv = Date.now();
    const ops = msg.ops;
    const input = typeof msg.input === "string" ? msg.input.slice(0, 20) : "";
    const noevent = typeof msg.noevent === "number" ? msg.noevent : 0;
    const bad = (reason: string, late?: number) => {
      this.stop(p);
      this.last = "bad";
      this.record(p, "bad", { ops: Array.isArray(ops) ? (ops as number[]).slice(0, 40000) : [], input, noevent, reason, late });
      // 红包里核对不过也扣一次机会（照常玩的网页不会走到这里），免得拿它重抽
      if (this.host.strict) this.chances--;
      this.host.save(this);
      this.send({ t: "bad", reason, chances: this.chances, counted: this.host.strict });
      if (this.chances <= 0) this.end("chances");
    };
    if (!Array.isArray(ops) || ops.length > (p.limitSteps / HOLD + 2) * 2) return bad("操作的个数不对");
    const res = replay(p.pan, p.start, p.jolts, ops as number[], p.limitSteps);
    if (!res.ok) return bad(res.reason);
    const elapsed = recv - p.startAt, game = (res.steps / HZ) * 1000, late = Math.round(elapsed - game);
    if (elapsed < game - 50) return bad("比真实时间还快", late);
    const dynamic = this.settings.dynamic === "on", kNow = Math.floor(elapsed / TICK_MS), kFill = Math.floor(game / TICK_MS);
    const said = dynamic ? msg.k : 0;
    // 服务还没推过的档、不是整数的：网页被改过
    if (dynamic && (!Number.isInteger(said) || (said as number) < 0 || (said as number) > kNow)) return bad("金额对不上", late);
    const slow = dynamic && late > LATE_MS;
    const k = !dynamic ? 0 : slow ? kFill : Math.max(0, kFill - EARLY_TICKS, Math.min(said as number, kFill + LATE_TICKS));
    this.stop(p);
    const cap = this.settings.cap || Infinity, base = this.settings.base;
    const v = this.value(p, k as number), lowered = slow && v > base;
    const wanted = Math.min(lowered ? base : v, Math.max(0, cap - this.total));
    const amount = this.host.credit(this, wanted);
    this.total += amount;
    this.last = "ok";
    const why = slow ? `晚了 ${(late / 1000).toFixed(1)} 秒，按涂满那一刻的档 ${kFill}${lowered ? `，金额 ${v} 按基线 ${base}` : ""}`
      : k !== said ? `金额档 ${said} 改按 ${k}（涂满那一刻是 ${kFill}）` : "";
    const st = this.record(p, "ok", { ops: ops as number[], input, noevent, steps: res.steps, amount, tick: k, reason: why, late });
    this.done.push({ stage: p.stage, shape: p.shapeName, result: "ok", amount, seconds: res.steps / HZ });
    this.host.save(this);
    const after = this.total >= cap ? "cap" : this.host.blocked(this);
    this.send({ t: "ok", amount, wanted, total: this.total, steps: res.steps, stats: st, capped: after === "cap", ends: after, late: lowered ? late : 0, base });
    if (after) this.end(after);
  }

  timeout(p: PanState | null = this.cur, by: "server" | "client" | "closed" = "client", msg: Record<string, unknown> = {}) {
    if (!p || p.ended || this.over) return;
    this.stop(p);
    this.chances--;
    this.last = "timeout";
    const ops = Array.isArray(msg.ops) && msg.ops.length <= (p.limitSteps / HOLD + 2) * 2 && msg.ops.every((v) => Number.isInteger(v) && Math.abs(v as number) <= 1000) ? (msg.ops as number[]) : [];
    this.record(p, "timeout", {
      reason: { server: "服务等到超时", client: "网页报超时", closed: "连接断了" }[by], ops,
      input: typeof msg.input === "string" ? msg.input.slice(0, 20) : "", noevent: typeof msg.noevent === "number" ? msg.noevent : 0,
    });
    this.done.push({ stage: p.stage, shape: p.shapeName, result: "timeout", amount: 0, seconds: p.limitSteps / HZ });
    this.host.save(this);
    this.send({ t: "timeout", chances: this.chances });
    if (this.chances <= 0) this.end("chances");
  }

  next() {
    if (this.over || (this.cur && !this.cur.ended)) return;
    const why = this.host.blocked(this);
    if (why) return this.end(why);
    if (this.last === "ok") this.stage++;
    this.newPan();
  }

  private static WHY: Record<EndReason, string> = {
    cashout: "点了领取并结束", chances: "机会用完", cap: "拿到每人最多", empty: "游戏里的奖励发完了",
    closing: "快截止了", ended: "红包结束了", closed: "连接断了",
  };

  /** 结束：正在涂的那锅不算 */
  end(reason: EndReason) {
    if (this.over) return;
    if (this.cur && !this.cur.ended) {
      const p = this.cur;
      this.stop(p);
      this.record(p, "abandoned", { reason: Run.WHY[reason] });
    }
    this.over = true;
    this.reason = reason;
    this.host.save(this);
    this.host.finish(this).then((extra) => {
      this.extra = extra;
      this.host.save(this);
      this.sendOver();
    }, (e) => {
      console.error("结束时出错", e);
      this.sendOver();
    });
  }

  private sendOver() {
    this.send({ t: "over", reason: this.reason, total: this.total, pans: this.done, ...this.extra });
  }
}
