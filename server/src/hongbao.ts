// 红包信息（开发包 AGENTS.md「红包信息」）：GET <站>/api/hongbao/<编号>。
// 参数开放后不变；status、paused 30 秒读一次。读不到先用上次的，从没读到过就拒绝这一次。
// 再把发红包的人填的六项换成一局的设置；其余（限时倍数、撞的力度、金额怎么跳）用服务的默认值。
import { DEFAULTS, type Settings } from "./game";

export interface HongbaoInfo {
  id: string;
  status: "active" | "ended" | "draft";
  paused?: boolean;
  sender?: string;
  judge?: { id: string; version: number } | null;
  params?: Record<string, unknown>;
  unit?: string;
  step?: string;
  units?: { pool: number; unclaimed: number | null };
  openedAt?: string;
  deadlineAt?: string | null;
  scope?: { levels: number[]; users: { username: string }[] } | null;
}

export class HongbaoInfos {
  private kept = new Map<string, { info: HongbaoInfo; at: number }>();
  private fetch: typeof fetch;
  private now: () => number;

  constructor(private site: string, opts: { fetch?: typeof fetch; now?: () => number } = {}) {
    this.fetch = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  /** 30 秒内用上次读到的；读不到也用上次的；从没读到过是 null。没有这个红包是 "missing" */
  async get(id: string, fresh = false): Promise<HongbaoInfo | "missing" | null> {
    const kept = this.kept.get(id);
    if (!fresh && kept && this.now() - kept.at < 30_000) return kept.info;
    try {
      const r = await this.fetch(`${this.site}/api/hongbao/${encodeURIComponent(id)}`);
      if (r.status === 404) return "missing";
      if (!r.ok) return kept?.info ?? null;
      const info = (await r.json()) as HongbaoInfo;
      this.kept.set(id, { info, at: this.now() });
      return info;
    } catch {
      return kept?.info ?? null;
    }
  }
}

/** 截止前多久收尾：不开新局，正在玩的停下、自动领取（同矿洞夺宝） */
export const CLOSE_BEFORE = 2 * 60_000;

const int = (v: unknown, min: number, max: number, dflt: number) =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : dflt;

/** 发红包的人填的六项 → 一局的设置。判定器的 check 已经挡过不合理的，这里只防读到奇怪的值 */
export function settingsOf(info: HongbaoInfo): Settings {
  const p = info.params ?? {};
  const pool = info.units?.pool ?? 0;
  return {
    ...DEFAULTS,
    base: int(p.base, 1, Math.max(1, pool), DEFAULTS.base),
    chances: int(p.chances, 1, 9, DEFAULTS.chances),
    dynamic: p.dynamic === false ? "off" : "on",
    difficulty: p.difficulty === "hard" ? "hard" : "easy",
    order: p.order === "ladder" ? "ladder" : "random",
    cap: p.cap == null ? 0 : int(p.cap, 1, Math.max(1, pool), 0),
  };
}
