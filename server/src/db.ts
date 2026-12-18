// SQLite：每一锅（给统计页看），和红包里每个人的这一局（预算、待领、凭证都靠它，重启后接上）。
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type PanRow = {
  run_id: string; player: string; at: number; input: string; ua: string;
  shape: string; stage: number; difficulty: string; limit_steps: number; ref_steps: number;
  result: string; reason: string; steps: number; amount: number; tick: number;
  jolts_n: number; toward: number; half_rise: number | null; jerk: number; sat: number;
  noevent: number; samples: number; settings: string; ops: Uint8Array | null; jolts: string;
  hongbao: string; user_id: string;
  /** 交上来比涂满那一刻晚了多少毫秒（网络两趟加上网页停住的时间）；核对前就不通过的、超时的没有 */
  late_ms: number | null;
};

/** 红包里一个人的这一局。state：playing 还在玩（断线了也是），over 结束了（结束时签好凭证） */
export type RunRow = {
  hongbao: string; user_id: string; username: string; name: string; level: number;
  run_id: string; state: "playing" | "over"; total: number; chances: number; stage: number;
  last: string | null; shape: string | null; used: string; done: string; reason: string | null;
  voucher: string | null; started_at: number; ended_at: number | null;
  /** 涂满了几锅（排行榜用） */
  ok_pans: number;
  /** 网页报来领到了的时间（排行榜分开写“已领”“还没领”；只用来显示） */
  claimed_at: number | null;
};

export function openDb(path: string) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(`CREATE TABLE IF NOT EXISTS pans (
    id INTEGER PRIMARY KEY, run_id TEXT, player TEXT, at INTEGER, input TEXT, ua TEXT,
    shape TEXT, stage INTEGER, difficulty TEXT, limit_steps INTEGER, ref_steps INTEGER,
    result TEXT, reason TEXT, steps INTEGER, amount INTEGER, tick INTEGER,
    jolts_n INTEGER, toward INTEGER, half_rise REAL, jerk REAL, sat REAL,
    noevent INTEGER, samples INTEGER, settings TEXT, ops BLOB, jolts TEXT)`);
  // 试玩版的表没有这两列
  const cols = new Set((db.query("PRAGMA table_info(pans)").all() as { name: string }[]).map((c) => c.name));
  for (const c of ["hongbao", "user_id"]) if (!cols.has(c)) db.exec(`ALTER TABLE pans ADD COLUMN ${c} TEXT NOT NULL DEFAULT ''`);
  if (!cols.has("late_ms")) db.exec("ALTER TABLE pans ADD COLUMN late_ms INTEGER");
  db.exec(`CREATE TABLE IF NOT EXISTS runs (
    hongbao TEXT NOT NULL, user_id TEXT NOT NULL, username TEXT NOT NULL, name TEXT NOT NULL, level INTEGER NOT NULL,
    run_id TEXT NOT NULL, state TEXT NOT NULL, total INTEGER NOT NULL, chances INTEGER NOT NULL, stage INTEGER NOT NULL,
    last TEXT, shape TEXT, used TEXT NOT NULL, done TEXT NOT NULL, reason TEXT,
    voucher TEXT, started_at INTEGER NOT NULL, ended_at INTEGER, ok_pans INTEGER NOT NULL, claimed_at INTEGER,
    PRIMARY KEY (hongbao, user_id))`);
  const ins = db.prepare(`INSERT INTO pans (run_id, player, at, input, ua, shape, stage, difficulty, limit_steps, ref_steps,
    result, reason, steps, amount, tick, jolts_n, toward, half_rise, jerk, sat, noevent, samples, settings, ops, jolts, hongbao, user_id, late_ms)
    VALUES ($run_id, $player, $at, $input, $ua, $shape, $stage, $difficulty, $limit_steps, $ref_steps,
    $result, $reason, $steps, $amount, $tick, $jolts_n, $toward, $half_rise, $jerk, $sat, $noevent, $samples, $settings, $ops, $jolts, $hongbao, $user_id, $late_ms)`);
  const putRun = db.prepare(`INSERT OR REPLACE INTO runs (hongbao, user_id, username, name, level, run_id, state, total, chances, stage,
    last, shape, used, done, reason, voucher, started_at, ended_at, ok_pans, claimed_at)
    VALUES ($hongbao, $user_id, $username, $name, $level, $run_id, $state, $total, $chances, $stage,
    $last, $shape, $used, $done, $reason, $voucher, $started_at, $ended_at, $ok_pans, $claimed_at)`);
  const board = db.prepare(`SELECT user_id, name, total, ok_pans, state, claimed_at FROM runs
    WHERE hongbao = ? AND total > 0 ORDER BY total DESC, COALESCE(ended_at, started_at) ASC LIMIT ?`);
  const claimed = db.prepare("UPDATE runs SET claimed_at = ? WHERE hongbao = ? AND user_id = ? AND voucher IS NOT NULL AND claimed_at IS NULL");
  const getRun = db.prepare("SELECT * FROM runs WHERE hongbao = ? AND user_id = ?");
  const spent = db.prepare("SELECT COALESCE(SUM(total), 0) AS n FROM runs WHERE hongbao = ?");
  const dollars = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [`$${k}`, v]));
  return {
    add(r: PanRow) { ins.run(dollars(r) as never); },
    putRun(r: RunRow) { putRun.run(dollars(r) as never); },
    run(hongbao: string, userId: string) { return (getRun.get(hongbao, userId) as RunRow | null) ?? null; },
    /** 排行榜：这个红包里已得最多的 */
    board(hongbao: string, limit = 10) {
      return board.all(hongbao, limit) as Pick<RunRow, "user_id" | "name" | "total" | "ok_pans" | "state" | "claimed_at">[];
    },
    /** 网页报来领到了；改了回 true */
    markClaimed(hongbao: string, userId: string, at = Date.now()) { return claimed.run(at, hongbao, userId).changes > 0; },
    /** 这个红包里游戏已经分出去多少（最小单位） */
    spent(hongbao: string) { return (spent.get(hongbao) as { n: number }).n; },
    recent(limit = 500) {
      return db.query(`SELECT id, run_id, player, at, input, shape, stage, difficulty, limit_steps, ref_steps, result, reason,
        steps, amount, tick, jolts_n, toward, half_rise, jerk, sat, noevent, samples, hongbao, late_ms FROM pans ORDER BY id DESC LIMIT ?`).all(limit);
    },
    close() { db.close(); },
  };
}
export type Db = ReturnType<typeof openDb>;
