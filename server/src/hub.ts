// 红包里的游戏：一个人在一个红包里玩一局（断线、刷新、换设备回来接着玩），
// 预算按红包信息的 units.pool 管（先到先得，分完大家停下），截止前 2 分钟收尾，结束时签凭证。
// 做法见开发包 AGENTS.md「中大型游戏：游戏放在自己的服务上」。
import { inScope, type PageClaims } from "./auth";
import type { Db, RunRow } from "./db";
import { Run, type EndReason, type RunHost } from "./game";
import { CLOSE_BEFORE, settingsOf, type HongbaoInfo, type HongbaoInfos } from "./hongbao";
import type { Signer } from "./voucher";

type Send = (msg: Record<string, unknown>) => void;

/** 一条连接（一个网页）：认过人以后才有 who */
export interface Conn {
  send: Send;
  close(): void;
  who?: { claims: PageClaims; key: string };
  ua: string;
}

const keyOf = (hongbao: string, userId: string) => `${hongbao}:${userId}`;

export class Hub {
  private runs = new Map<string, { run: Run; conn: Conn | null }>();
  /** 每个红包：最近读到的红包信息，和连着的网页 */
  private hbs = new Map<string, { info: HongbaoInfo; conns: Set<Conn> }>();
  private sweeper: ReturnType<typeof setInterval>;
  private now: () => number;

  constructor(private o: { db: Db; infos: HongbaoInfos; signer: Signer | null; judge: string; now?: () => number }) {
    this.now = o.now ?? Date.now;
    // 每 5 秒看一遍：红包结束、快截止、预算分完的，正在玩的停下来、签凭证
    this.sweeper = setInterval(() => void this.sweep(), 5000);
  }

  stop() { clearInterval(this.sweeper); }

  /** 游戏里还剩（最小单位）：总奖池减去游戏已经分出去的 */
  left(info: HongbaoInfo) {
    return Math.max(0, (info.units?.pool ?? 0) - this.o.db.spent(info.id));
  }

  private closesAt(info: HongbaoInfo) {
    return info.deadlineAt ? Date.parse(info.deadlineAt) - CLOSE_BEFORE : Infinity;
  }

  /** 现在能不能开锅；不能就回原因 */
  private why(info: HongbaoInfo): EndReason | null {
    if (info.status !== "active") return "ended";
    if (this.now() >= this.closesAt(info)) return "closing";
    if (this.left(info) <= 0) return "empty";
    return null;
  }

  /** 网页认过人：读红包信息，挡掉不能玩的，告诉网页他的情况 */
  async hello(conn: Conn, claims: PageClaims) {
    const info = await this.o.infos.get(claims.hongbao);
    if (info === "missing") return conn.send({ t: "deny", why: "没有这个红包" });
    if (!info) return conn.send({ t: "deny", why: "读不到红包信息，请稍后再试" });
    if (info.judge?.id !== this.o.judge) return conn.send({ t: "deny", why: "这个红包没有用涂黄油的判定器" });
    if (!inScope(info.scope, claims)) return conn.send({ t: "deny", why: "你不在这个红包的领取范围内" });
    const key = keyOf(info.id, claims.sub);
    conn.who = { claims, key };
    this.track(info, conn);
    const row = this.o.db.run(info.id, claims.sub);
    conn.send({
      t: "hello", left: this.left(info), pool: info.units?.pool ?? 0, unit: info.unit ?? "LDC", step: info.step ?? "0.01",
      closesAt: Number.isFinite(this.closesAt(info)) ? this.closesAt(info) : null, paused: !!info.paused,
      why: this.why(info), settings: settingsOf(info), me: claims.sub, board: this.board(info.id),
      run: row ? { state: row.state, total: row.total, chances: row.chances, stage: row.stage, voucher: row.voucher } : null,
    });
  }

  /** 排行榜：已得最多的前 10 个，昵称、已得、涂满几锅、在玩 / 还没领 / 已领 */
  board(hongbao: string) {
    return this.o.db.board(hongbao).map((r) => ({
      id: r.user_id, name: r.name, total: r.total, pans: r.ok_pans,
      state: r.state === "playing" ? "playing" : r.claimed_at ? "claimed" : "unclaimed",
    }));
  }

  /** 游戏里还剩：只答连着人的红包（别的红包不去红包站读） */
  leftKnown(hongbao: string) {
    const h = this.hbs.get(hongbao);
    return h ? this.left(h.info) : null;
  }

  /** 网页报来领到了（只用来在排行榜上写“已领”） */
  claimed(conn: Conn) {
    const who = conn.who;
    if (who && this.o.db.markClaimed(who.claims.hongbao, who.claims.sub)) this.spread(who.claims.hongbao);
  }

  private track(info: HongbaoInfo, conn: Conn) {
    const h = this.hbs.get(info.id);
    if (h) { h.info = info; h.conns.add(conn); }
    else this.hbs.set(info.id, { info, conns: new Set([conn]) });
  }

  /** 点开始：还没玩过就开一局；玩到一半接着玩；结束了再说一遍结果（带凭证） */
  async start(conn: Conn) {
    const who = conn.who;
    if (!who) return;
    const h = this.hbs.get(who.claims.hongbao);
    if (!h) return;
    let slot = this.runs.get(who.key);
    if (!slot) {
      const row = this.o.db.run(h.info.id, who.claims.sub);
      const run = row ? this.restore(row, h.info, conn) : null;
      if (!row) {
        if (h.info.paused) return conn.send({ t: "deny", why: "红包暂停领取了，请稍后再来" });
        const why = this.why(h.info);
        if (why) return conn.send({ t: "closed", why, left: this.left(h.info) });
      }
      slot = { run: run ?? new Run(() => {}, this.o.db, who.claims.username, conn.ua, settingsOf(h.info), this.host(h.info, who.claims)), conn: null };
      this.runs.set(who.key, slot);
    }
    // 别的网页正在玩这一局：那边这一锅算超时，换到这里
    if (slot.conn && slot.conn !== conn) {
      const old = slot.conn;
      slot.run.attach(null);
      old.send({ t: "elsewhere" });
      old.close();
    }
    slot.conn = conn;
    slot.run.attach(conn.send);
    slot.run.start();
  }

  /** 这条连接正在玩的那一局（别的网页接过去了就没有） */
  runOf(conn: Conn) {
    const slot = conn.who && this.runs.get(conn.who.key);
    return slot && slot.conn === conn ? slot.run : null;
  }

  /** 网页关了、断了：正在涂的那锅算超时；结束了的一局放掉（数据库里有） */
  gone(conn: Conn) {
    if (!conn.who) return;
    this.hbs.get(conn.who.claims.hongbao)?.conns.delete(conn);
    const slot = this.runs.get(conn.who.key);
    if (!slot || slot.conn !== conn) return;
    slot.conn = null;
    slot.run.attach(null);
    if (slot.run.over) this.runs.delete(conn.who.key);
  }

  private restore(row: RunRow, info: HongbaoInfo, conn: Conn) {
    const claims = conn.who!.claims;
    return Run.restore(
      {
        id: row.run_id, total: row.total, chances: row.chances, stage: row.stage, last: row.last as Run["last"], shape: row.shape,
        used: JSON.parse(row.used), done: JSON.parse(row.done), over: row.state === "over", reason: row.reason as EndReason | null,
        extra: row.voucher ? { voucher: row.voucher } : {},
      },
      this.o.db, claims.username, conn.ua, settingsOf(info), this.host(info, claims),
    );
  }

  private host(info: HongbaoInfo, claims: PageClaims): RunHost {
    const startedAt = this.now();
    const hub = this;
    return {
      strict: true,
      tag: { hongbao: info.id, userId: claims.sub },
      credit(_run, amount) {
        const give = Math.min(amount, hub.left(info));
        // 分完了：同一个红包里正在玩的都停下
        if (give > 0) queueMicrotask(() => hub.spread(info.id));
        return give;
      },
      blocked: () => this.why(this.hbs.get(info.id)?.info ?? info),
      save(run) {
        const s = run.saved();
        const row = hub.o.db.run(info.id, claims.sub);
        hub.o.db.putRun({
          hongbao: info.id, user_id: claims.sub, username: claims.username, name: claims.name || claims.username, level: claims.level,
          run_id: s.id, state: s.over ? "over" : "playing", total: s.total, chances: s.chances, stage: s.stage,
          last: s.last, shape: s.shape, used: JSON.stringify(s.used), done: JSON.stringify(s.done), reason: s.reason,
          voucher: (s.extra.voucher as string | undefined) ?? null, started_at: row?.started_at ?? startedAt,
          ended_at: s.over ? (row?.ended_at ?? hub.now()) : null,
          ok_pans: s.done.filter((d) => d.result === "ok").length, claimed_at: row?.claimed_at ?? null,
        });
      },
      async finish(run) {
        queueMicrotask(() => hub.spread(info.id)); // 排行榜上从“在玩”变成“还没领”
        if (run.total <= 0 || !hub.o.signer) return {};
        const voucher = await hub.o.signer.sign({ openedAt: Date.parse(info.openedAt ?? ""), id: claims.sub, amount: run.total });
        return { voucher };
      },
    };
  }

  /** 游戏里还剩变了：告诉这个红包所有连着的网页；分完了就让正在玩的停下 */
  private spread(hongbao: string) {
    const h = this.hbs.get(hongbao);
    if (!h) return;
    const left = this.left(h.info);
    const board = this.board(hongbao);
    for (const c of h.conns) c.send({ t: "left", left, board });
    if (left <= 0) this.stopAll(hongbao, "empty");
  }

  private stopAll(hongbao: string, why: EndReason) {
    for (const [key, slot] of this.runs) if (key.startsWith(`${hongbao}:`) && !slot.run.over) slot.run.end(why);
  }

  /** 重读连着人的红包：结束了、快截止了就收尾 */
  async sweep() {
    for (const [id, h] of this.hbs) {
      if (h.conns.size === 0 && ![...this.runs.keys()].some((k) => k.startsWith(`${id}:`))) { this.hbs.delete(id); continue; }
      const info = await this.o.infos.get(id);
      if (info && info !== "missing") h.info = info;
      const why = this.why(h.info);
      if (why === "ended" || why === "closing") this.stopAll(id, why);
    }
  }
}
