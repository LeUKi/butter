import { coinTail } from "../core/stats";

type Row = {
  id: number; player: string; at: number; input: string; shape: string; stage: number; difficulty: string;
  limit_steps: number; ref_steps: number; result: string; reason: string; steps: number; amount: number;
  jolts_n: number; toward: number; half_rise: number | null; jerk: number; sat: number; noevent: number; samples: number;
  late_ms: number | null;
};

const $ = (id: string) => document.getElementById(id)!;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const median = (a: number[]) => { if (!a.length) return NaN; const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
const f = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "—");
const chance = (n: number, k: number) => { if (!n) return "—"; const p = coinTail(n, k); return p < 1e-4 ? `<span class="flag">${p.toExponential(1)}</span>` : p.toFixed(3); };
const RESULT: Record<string, string> = { ok: "涂满", timeout: "超时", bad: "没通过", abandoned: "没涂完就结束" };
const INPUT: Record<string, string> = { mouse: "鼠标", touch: "触屏", pen: "笔", gyro: "陀螺仪", bot: "脚本", none: "没有操作", "": "—" };

let data: { rows: Row[]; refs: Record<string, { name: string; steps: number }> };

function group(rows: Row[], key: (r: Row) => string) {
  const m = new Map<string, Row[]>();
  for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k)!.push(r); }
  return m;
}

function summary(el: HTMLElement, rows: Row[], key: (r: Row) => string, label: (k: string) => string, head: string) {
  const out = [`<tr><th class="l">${head}</th><th>锅数</th><th>涂满</th><th>超时</th><th>没通过</th><th>用时中位（秒）</th><th>比参考中位</th><th>碰后朝抵消</th><th>偶然的机会</th><th>纠正升到一半中位</th><th>急变中位</th><th>打满中位</th><th>没有输入事件却在变</th></tr>`];
  for (const [k, rs] of group(rows, key)) {
    const ok = rs.filter((r) => r.result === "ok");
    const n = rs.reduce((a, r) => a + r.jolts_n, 0), t = rs.reduce((a, r) => a + r.toward, 0);
    out.push(`<tr><td class="l">${label(k)}</td><td>${rs.length}</td><td>${ok.length}</td><td>${rs.filter((r) => r.result === "timeout").length}</td><td>${rs.filter((r) => r.result === "bad").length}</td>
      <td>${f(median(ok.map((r) => r.steps / 120)), 1)}</td><td>${f(median(ok.map((r) => r.steps / r.ref_steps)))}</td>
      <td>${t}/${n}</td><td>${chance(n, t)}</td><td>${f(median(ok.filter((r) => r.half_rise != null).map((r) => r.half_rise!)))}</td>
      <td>${f(median(ok.map((r) => r.jerk)), 3)}</td><td>${f(median(ok.map((r) => r.sat * 100)), 0)}%</td><td>${rs.reduce((a, r) => a + r.noevent, 0)}</td></tr>`);
  }
  el.innerHTML = out.join("");
}

function render() {
  const who = (document.getElementById("who") as HTMLSelectElement).value;
  const rows = data.rows.filter((r) => !who || r.player === who);
  summary($("by-input"), rows, (r) => r.input, (k) => INPUT[k] ?? k, "操作方式");
  summary($("by-player"), rows, (r) => `${r.player}·${r.input}`, (k) => { const [p, i] = k.split("·"); return `${esc(p)}（${INPUT[i] ?? esc(i)}）`; }, "人");
  const out = [`<tr><th>时间</th><th class="l">人</th><th class="l">操作</th><th class="l">锅</th><th>第几锅</th><th class="l">难度</th><th class="l">结果</th><th>用时</th><th>限时</th><th>参考</th><th>金额</th><th>交晚了</th><th>碰后朝抵消</th><th>升到一半</th><th>急变</th><th>打满</th><th>无事件变化</th><th class="l">原因</th></tr>`];
  for (const r of rows) {
    out.push(`<tr><td>${new Date(r.at).toLocaleString("zh-CN", { hour12: false })}</td><td class="l">${esc(r.player)}</td><td class="l">${INPUT[r.input] ?? esc(r.input)}</td>
      <td class="l">${data.refs[r.shape]?.name ?? r.shape}</td><td>${r.stage}</td><td class="l">${r.difficulty === "hard" ? "困难" : "简单"}</td><td class="l">${RESULT[r.result] ?? r.result}</td>
      <td>${r.steps ? (r.steps / 120).toFixed(1) : "—"}</td><td>${(r.limit_steps / 120).toFixed(1)}</td><td>${(r.ref_steps / 120).toFixed(1)}</td><td>${(r.amount / 100).toFixed(2)}</td>
      <td>${r.late_ms == null ? "—" : (r.late_ms / 1000).toFixed(2)}</td><td>${r.toward}/${r.jolts_n}</td><td>${r.half_rise == null ? "—" : r.half_rise.toFixed(2)}</td><td>${r.jerk.toFixed(3)}</td><td>${(r.sat * 100).toFixed(0)}%</td><td>${r.noevent}</td><td class="l">${esc(r.reason)}</td></tr>`);
  }
  $("rows").innerHTML = out.join("");
}

async function load() {
  data = await (await fetch(`/api/stats${location.search}`)).json(); // 线上要带 ?key=
  const sel = document.getElementById("who") as HTMLSelectElement;
  for (const p of [...new Set(data.rows.map((r) => r.player))]) { const o = document.createElement("option"); o.value = o.textContent = p; sel.appendChild(o); }
  sel.onchange = render;
  render();
}
load();
