// 涂黄油的网页：画锅、收操作、本地边玩边算，涂满时把操作交给服务核对。
// 红包里（在红包页的附带网页里打开）：hb.identity() 认人，服务管钱，结束时把服务签的凭证 hb.submit() 领取。
// 单独打开只说一句去红包页；本机开发模式还能试玩、调参。
import { greedy } from "../core/bot";
import { quantize } from "../core/input";
import { buildPan, CELL, GRID, HOLD, HZ, type Jolt, KNOCK_WARN, type Pan, Sim, SPAN } from "../core/sim";
import { panStats } from "../core/stats";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
// 金额都是最小单位的整数；按红包的最小单位写（LDC、🐟 是 0.01）
const cur = { unit: "LDC", step: 0.01, dec: 2 };
const money = (v: number) => (v * cur.step).toFixed(cur.dec);
function setUnit(unit: string, step: string) {
  cur.unit = unit;
  cur.step = Number(step) || 0.01;
  cur.dec = step.includes(".") ? step.split(".")[1].length : 0;
  document.querySelectorAll(".unit").forEach((e) => { e.textContent = unit; });
}

// ---------- 设置 ----------
type Settings = Record<string, number | string>;
const TUNE: [key: string, label: string, step: number][] = [
  ["easyFactor", "简单：限时是参考用时的几倍", 0.1],
  ["easyDecay", "简单：每往后一锅，限时乘以", 0.01],
  ["hardFactor", "困难：限时是参考用时的几倍", 0.1],
  ["hardDecay", "困难：每往后一锅，限时乘以", 0.01],
  ["joltMag", "撞一下的力度（0 是不撞）", 0.1],
  ["joltGapLo", "最短隔几秒撞一次", 0.1],
  ["joltGapHi", "最长隔几秒撞一次", 0.1],
  ["amtLo", "动态奖励：金额最低是基线的几倍", 0.05],
  ["amtHi", "动态奖励：金额最高是基线的几倍", 0.1],
  ["amtVol", "动态奖励：金额跳得多猛", 0.05],
  ["amtJump", "动态奖励：每 0.25 秒突然跳一下的机会", 0.01],
  ["delayMs", "锅出来后几毫秒开始计时", 100],
];
const SETTINGS_V = "6";
let defaults: Settings = {};
let settings: Settings = {};
const local = {
  name: localStorage.getItem("butter.name") || "",
  gyro: localStorage.getItem("butter.gyro") !== "off", // 手机上陀螺仪开着没有（和手指拖一起管）
  butter: localStorage.getItem("butter.butter") || "cube",
  bot: localStorage.getItem("butter.bot") === "1",
  data: localStorage.getItem("butter.data") === "1",
};
function saveSettings() { localStorage.setItem("butter.settings", JSON.stringify(settings)); }

// ---------- 连接 ----------
let ws: WebSocket | null = null;
function connect() {
  // 模拟器里网页不在服务上，地址由打包脚本写进 window.BUTTER
  const sock = new WebSocket(window.BUTTER?.svc ?? `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws = sock;
  sock.onmessage = (e) => { if (ws === sock) onMessage(JSON.parse(e.data)); };
  sock.onclose = () => { if (ws !== sock) return; ws = null; lost(); };
}
const send = (m: Record<string, unknown>) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
function lost() {
  if (HBM.on) {
    HBM.authed = false;
    if (HBM.replaced) return;
    if (phase === "countdown" || phase === "playing" || phase === "waiting" || phase === "result") {
      hideHud();
      showCard({ title: "连接断了", text: "正在涂的这一锅算超时。重新连上就接着玩。", main: ["重新连接", () => { hideCard(); void join("play"); }] });
    } else if (phase === "menu" && HBM.joining) gateSay("连接断了。", ["重新连接", () => void join(HBM.intent || "play")]);
    return;
  }
  if (phase !== "menu" && phase !== "over") showCard({ title: "连接断了", text: "和服务的连接断了，这一次游戏结束。刷新页面可以重新开始。", main: ["刷新", () => location.reload()] });
}

// ---------- 一锅的状态 ----------
type Phase = "menu" | "countdown" | "playing" | "waiting" | "result" | "over";
let phase: Phase = "menu";
let pan: Pan | null = null;
let sim: Sim | null = null;
let panMsg: { stage: number; shapeName: string; limitSteps: number; jolts: Jolt[]; start: [number, number]; chances: number; total: number; base: number; dynamic: boolean; amtLo: number; amtHi: number; tickMs: number; cap: number } | null = null;
let startPerf = 0;
let countdownEnd = 0;
let ops: number[] = [];
let prevQ: [number, number] = [0, 0];
let amounts: { k: number; v: number; at: number }[] = [];
let lastAmt = { k: 0, v: 0 };
let total = 0;
let chances = 0;
let maxChances = 0;
let bot: ReturnType<typeof greedy> | null = null;
let shakeAt = -1, shakeDir: [number, number] = [0, 0];
// 撞一下：被撞的那个锅边点（锅的坐标）、黄油滑过的残影
let hitRim: [number, number] | null = null, hitAt = -1;
let trail: { x: number; y: number; t: number }[] = [];
let warnRim = { step: -1, r: 1 };
let seenJolt = -1;
let doneSteps = 0;

// 操作来源：每个操作之间有没有收到输入事件、是哪种
let target: [number, number] = [0, 0];
let dragVec: [number, number] = [0, 0]; // 手指拖出来的倾斜
let gyroVec: [number, number] = [0, 0]; // 歪手机歪出来的倾斜
let targetChanged = false;
let eventSince = false;
let noevent = 0;
const sourceCount: Record<string, number> = {};
let lastSource = "none";

// ---------- 画布 ----------
const canvas = $<HTMLCanvasElement>("stage");
const ctx = canvas.getContext("2d")!;
let W = 0, H = 0, DPR = 1;
let K = 1; // 界面跟屏幕缩放的倍数：根字号 / 16（见 style.css 的 html font-size）
function resize() {
  DPR = Math.min(2, window.devicePixelRatio || 1);
  W = window.innerWidth; H = window.innerHeight;
  K = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 || 1;
  canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
}
window.addEventListener("resize", () => { resize(); layoutCache = null; });
resize();

// 锅和摇杆放在哪：摇杆常驻，一般在锅正下方（拇指自然落的地方），横屏、电脑上放右边、调参上面。
// 量一次顶栏、定时器、右下角按钮的位置算出来，屏幕大小变了、顶栏刚出来时重算（别每帧量）。
type Layout = { cx: number; cy: number; S: number; sx: number; sy: number; sr: number };
let layoutCache: Layout | null = null;
const PAN_HALF = 1.3; // 锅（连锅沿、把手、倾斜）上下左右最多伸出 S 的几倍
function measureLayout(): Layout {
  const rect = (id: string) => $(id).getBoundingClientRect();
  const g = 10 * K;
  const top = ($("hud").hidden ? 105 * K : rect("hud").bottom) + g;
  const dial = rect("dial"), timer = rect("timer"), corner = rect("corner");
  const D = dial.width || 104 * K, sr = D / 2;
  const capS = W * 0.38;
  // 锅正下方：摇杆底下就是定时器那一排；太挤就让锅和摇杆重一点（用户说没关系）
  const uy = Math.min(timer.top || H, corner.top || H) - g - sr;
  const avail = uy - sr - g - top;
  let uS = Math.min(capS, avail / (2 * PAN_HALF));
  if (uS < capS) uS = Math.min(capS, (uy - sr * 0.4 - top) / (2 * PAN_HALF));
  const under: Layout = { cx: W / 2, cy: top + Math.max(avail / 2, PAN_HALF * uS), S: uS, sx: W / 2, sy: uy, sr };
  // 右边：调参上面；锅还是在正中，左右给摇杆让出来
  const sx = (corner.right || W - 16 * K) - sr, sy = (corner.top || H) - g - sr;
  const sideS = Math.min(capS, (H - 170 * K) * 0.38, (sx - sr - g - W / 2) / PAN_HALF);
  const side: Layout = { cx: W / 2, cy: H / 2 + 20 * K, S: sideS, sx, sy, sr };
  return sy - sr >= top && sideS > under.S * 1.1 ? side : under;
}
const view = () => (layoutCache ??= measureLayout());

// 黄油层：256×256 的小图，涂上一格画一格
const covCanvas = document.createElement("canvas");
covCanvas.width = GRID; covCanvas.height = GRID;
const covCtx = covCanvas.getContext("2d")!;
let covImg = covCtx.createImageData(GRID, GRID);
let covDirty = false;
const grain = new Float32Array(GRID * GRID);
for (let k = 0; k < grain.length; k++) grain[k] = Math.random();
function paintCells(cells: number[]) {
  const d = covImg.data;
  for (const k of cells) {
    const g = grain[k] * 18 - 9;
    d[4 * k] = 246 + g * 0.3; d[4 * k + 1] = 196 + g; d[4 * k + 2] = 64 + g; d[4 * k + 3] = 255;
  }
  if (cells.length) covDirty = true;
  cells.length = 0;
}

function ringPath(path: Path2D, pts: number[], S: number) {
  path.moveTo(pts[0] * S, pts[1] * S);
  for (let i = 2; i < pts.length; i += 2) path.lineTo(pts[i] * S, pts[i + 1] * S);
  path.closePath();
}
type Paths = { pan: Pan; S: number; outer: Path2D; floor: Path2D; columns: Path2D[]; handle: [number, number, number, number] };
let cachedPath: Paths | null = null;
function getPath(p: Pan, S: number) {
  if (!cachedPath || cachedPath.pan !== p || cachedPath.S !== S) {
    const outer = new Path2D(), floor = new Path2D();
    ringPath(outer, p.rings[0], S);
    for (const r of p.rings) ringPath(floor, r, S);
    // 洞画成一根立柱：比洞缩一圈，往哪边倾斜都不会挡住洞边的锅底
    const columns = p.rings.slice(1).map((r) => {
      let cx = 0, cy = 0, rad = 0;
      for (let i = 0; i < r.length; i += 2) { cx += r[i]; cy += r[i + 1]; }
      cx /= r.length / 2; cy /= r.length / 2;
      for (let i = 0; i < r.length; i += 2) rad += Math.hypot(r[i] - cx, r[i + 1] - cy);
      rad /= r.length / 2;
      const f = Math.max(0.3, 1 - 0.075 / rad), path = new Path2D();
      ringPath(path, r.map((v, i) => (i % 2 ? cy + (v - cy) * f : cx + (v - cx) * f)), S);
      return path;
    });
    // 锅柄：从锅边最靠右下的那一点伸出去
    const o = p.rings[0];
    let best = -Infinity, hx = 0, hy = 0;
    for (let i = 0; i < o.length; i += 2) { const v = o[i] * 0.6 + o[i + 1] * 0.8; if (v > best) { best = v; hx = o[i]; hy = o[i + 1]; } }
    cachedPath = { pan: p, S, outer, floor, columns, handle: [hx * S, hy * S, (hx + 0.6 * 0.55) * S, (hy + 0.8 * 0.55) * S] };
  }
  return cachedPath;
}

// 立体全靠平涂色块叠出来：锅底（能涂的那一面）整体做一次线性变形（斜着看，再跟着倾斜压扁），
// 锅沿比锅底宽一圈、往低的一边挪，所以低的一边露出内壁、高的一边露出外壁，锅底永远整个看得见。
const VIEW = 0.6; // 斜着看的程度：相当于一直往屏幕上方倾斜这么多
const RIM = 0.13; // 锅沿比锅底宽出多少（按锅的大小算）
const LIP = 0.045; // 锅沿顶面多宽
const tintDark = document.createElement("canvas"), tintLight = document.createElement("canvas");
for (const c of [tintDark, tintLight]) { c.width = GRID; c.height = GRID; }
function tint(c: HTMLCanvasElement, color: string) {
  const g = c.getContext("2d")!;
  g.globalCompositeOperation = "source-over";
  g.clearRect(0, 0, GRID, GRID);
  g.drawImage(covCanvas, 0, 0);
  g.globalCompositeOperation = "source-in";
  g.fillStyle = color;
  g.fillRect(0, 0, GRID, GRID);
}
// 方块黄油跟着拐弯转一点，撞墙时转得多
let spin = 0, lastV: [number, number] = [0, 0];

function draw(now: number) {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!pan || !sim) return;
  const { cx, cy, S } = view();
  const { outer: path, floor, columns, handle } = getPath(pan, S);
  // u 指向锅低的那一边（斜着看也算在里面）
  const ux = sim.tx + sim.ex, uy = sim.ty + sim.ey - VIEW, ul = Math.sqrt(ux * ux + uy * uy);
  let M = [1, 0, 0, 1];
  if (ul > 1e-3) {
    const c = 1 - 0.24 * Math.min(ul, 1.3), cs = ux / ul, sn = uy / ul;
    M = [cs * cs * c + sn * sn, cs * sn * (c - 1), cs * sn * (c - 1), sn * sn * c + cs * cs];
  }
  const gx = ux * 0.05 * S, gy = uy * 0.05 * S; // 锅沿相对锅底
  const ex = -ux * 0.11 * S, ey = -uy * 0.11 * S; // 锅身外壁往下伸
  let ox = 0, oy = 0;
  if (shakeAt >= 0) {
    const t = (now - shakeAt) / 220;
    if (t < 1) { const a = Math.sin(t * Math.PI * 5) * (1 - t) * 0.045 * S; ox += shakeDir[0] * a; oy += shakeDir[1] * a; } else shakeAt = -1;
  }
  const layer = (dx: number, dy: number, f: () => void) => {
    ctx.save();
    ctx.translate(cx + ox + dx, cy + oy + dy);
    ctx.transform(M[0], M[1], M[2], M[3], 0, 0);
    f();
    ctx.restore();
  };
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  // 桌上的影子
  layer(gx + ex * 1.3 + 0.03 * S, gy + ey * 1.3 + 0.07 * S, () => {
    ctx.fillStyle = ctx.strokeStyle = "#e3d6c4"; ctx.lineWidth = 2 * RIM * S;
    ctx.fill(path); ctx.stroke(path);
  });
  // 锅身外壁：从底下一层层叠到锅沿
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    layer(gx + ex * (1 - t), gy + ey * (1 - t), () => {
      ctx.fillStyle = ctx.strokeStyle = i === 0 ? "#16181b" : "#23262b";
      ctx.lineWidth = 2 * RIM * S * (0.7 + 0.3 * t);
      ctx.fill(path); ctx.stroke(path);
    });
  }
  // 锅柄：先画侧面再画顶面
  const drawHandle = (dx: number, dy: number, cols: [string, number][]) => layer(dx, dy, () => {
    for (const [c, w] of cols) {
      ctx.strokeStyle = c; ctx.lineWidth = w * S;
      ctx.beginPath(); ctx.moveTo(handle[0], handle[1]); ctx.lineTo(handle[2], handle[3]); ctx.stroke();
    }
  });
  drawHandle(gx + ex * 0.35, gy + ey * 0.35, [["#1c1814", 0.13]]);
  drawHandle(gx, gy, [["#3a332c", 0.13], ["#5a5047", 0.05]]);
  // 锅沿顶面（外缘一道亮边）和内壁
  layer(gx, gy, () => {
    ctx.strokeStyle = "#4d535c"; ctx.lineWidth = 2 * RIM * S; ctx.stroke(path);
    ctx.strokeStyle = "#2c2f34"; ctx.lineWidth = 2 * (RIM - 0.012) * S; ctx.stroke(path);
    ctx.fillStyle = ctx.strokeStyle = "#3c4149"; ctx.lineWidth = 2 * (RIM - LIP) * S;
    ctx.stroke(path); ctx.fill(path);
  });
  // 锅底、反光、黄油层（黄油层带一道深色侧边、一道浅色亮边）
  if (covDirty) { covCtx.putImageData(covImg, 0, 0); tint(tintDark, "#c98a1c"); tint(tintLight, "#fff1b8"); covDirty = false; }
  const eb = 0.016 * S * Math.min(1, ul + 0.3);
  const ebx = ul > 1e-3 ? (-ux / ul) * eb : 0, eby = (ul > 1e-3 ? (-uy / ul) * eb : 0) + 0.006 * S;
  layer(0, 0, () => {
    const g = ctx.createRadialGradient(-0.3 * S, -0.35 * S, 0.1 * S, 0, 0, 1.2 * S);
    g.addColorStop(0, "#4a4f57"); g.addColorStop(1, "#24272c");
    ctx.fillStyle = g; ctx.fill(floor, "evenodd");
    ctx.save();
    ctx.clip(floor, "evenodd");
    ctx.save();
    ctx.translate(-ux * 0.35 * S, -uy * 0.35 * S); ctx.rotate(-0.6);
    ctx.fillStyle = "rgba(255, 255, 255, 0.055)"; ctx.fillRect(-0.55 * S, -2 * S, 0.5 * S, 4 * S);
    ctx.fillStyle = "rgba(255, 255, 255, 0.07)"; ctx.fillRect(0.12 * S, -2 * S, 0.12 * S, 4 * S);
    ctx.restore();
    ctx.imageSmoothingEnabled = true;
    const a = -SPAN * S, b = 2 * SPAN * S;
    ctx.drawImage(tintDark, a + ebx, a + eby, b, b);
    ctx.drawImage(tintLight, a - ebx * 0.5, a - eby * 0.5, b, b);
    ctx.drawImage(covCanvas, a, a, b, b);
    // 快涂满时，把还没涂的地方标出来
    const left = pan!.n - sim!.painted;
    if (left > 0 && left < pan!.n * 0.05) {
      const B = 8, step = b / (GRID / B), pulse = 0.55 + 0.45 * Math.sin(now / 130);
      ctx.fillStyle = `rgba(255, 90, 60, ${0.35 + 0.45 * pulse})`;
      for (let bj = 0; bj < GRID / B; bj++) for (let bi = 0; bi < GRID / B; bi++) {
        let miss = 0;
        for (let j = bj * B; j < bj * B + B; j++) for (let i = bi * B; i < bi * B + B; i++) { const k = j * GRID + i; if (pan!.inside[k] && !sim!.covered[k]) miss++; }
        if (miss) { ctx.beginPath(); ctx.arc(a + (bi + 0.5) * step, a + (bj + 0.5) * step, Math.min(step * 0.6, 3 + Math.sqrt(miss) * 1.4), 0, Math.PI * 2); ctx.fill(); }
      }
    }
    ctx.restore();
  });
  // 洞里的立柱：从锅底叠到和锅沿一样高
  for (const col of columns) {
    for (let i = 0; i <= 6; i++) {
      const t = i / 6;
      layer(gx * t, gy * t, () => { ctx.fillStyle = i === 0 ? "#16181b" : "#23262b"; ctx.fill(col); });
    }
    layer(gx, gy, () => {
      ctx.fillStyle = "#2c2f34"; ctx.fill(col);
      ctx.strokeStyle = "#4d535c"; ctx.lineWidth = 0.024 * S; ctx.stroke(col);
    });
  }
  // 屏幕上的点：锅的坐标 (x, y) 跟着锅的倾斜和抖动
  const scr = (x: number, y: number, dx = 0, dy = 0): [number, number] => [cx + ox + dx + (M[0] * x + M[2] * y) * S, cy + oy + dy + (M[1] * x + M[3] * y) * S];
  // 被撞以后黄油滑过的拖尾：浅色，涂过的黄底和没涂的黑底上都看得出
  ctx.lineCap = "round"; ctx.strokeStyle = "#fffaf2";
  for (let i = 1; i < trail.length; i++) {
    const p = trail[i], q = trail[i - 1], age = now - p.t;
    if (age > 420) continue;
    const [px, py] = scr(p.x, p.y), [qx, qy] = scr(q.x, q.y), f = 1 - age / 420;
    ctx.globalAlpha = 0.6 * f; ctx.lineWidth = 0.17 * S * (0.35 + 0.65 * f);
    ctx.beginPath(); ctx.moveTo(qx, qy); ctx.lineTo(px, py); ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // 黄油块
  const bx = cx + ox + (M[0] * sim.x + M[2] * sim.y) * S, by = cy + oy + (M[1] * sim.x + M[3] * sim.y) * S;
  const vx = sim.vx, vy = sim.vy, sp = Math.sqrt(vx * vx + vy * vy);
  let top = by;
  if (local.butter === "cube") {
    const lp = Math.sqrt(lastV[0] * lastV[0] + lastV[1] * lastV[1]);
    if (sp > 0.2 && lp > 0.2) spin += ((lastV[0] * vy - lastV[1] * vx) / (sp * lp)) * 0.5;
    lastV = [vx, vy];
    // 越涂越小、越圆、越扁，像在化
    const f = sim.painted / pan.n, h = 0.12 * S * (1 - 0.3 * f), cr = h * (0.25 + 0.45 * f), z = 0.085 * S * (1 - 0.45 * f);
    const zx = ux * z * 0.45, zy = uy * z * 0.45;
    const face = (dx: number, dy: number, fill: string) => {
      ctx.save();
      ctx.translate(bx + dx, by + dy);
      ctx.transform(M[0], M[1], M[2], M[3], 0, 0);
      ctx.rotate(spin);
      ctx.fillStyle = fill;
      ctx.beginPath(); ctx.roundRect(-h, -h, 2 * h, 2 * h, cr); ctx.fill();
      ctx.restore();
    };
    face(ebx * 1.5, eby * 1.5 + 0.01 * S, "rgba(20, 12, 4, 0.3)");
    // 没化的黄油比化开的浅
    for (let i = 0; i <= 5; i++) { const t = i / 5; face(zx * t, zy * t, i === 0 ? "#c9952a" : "#e3b23c"); }
    face(zx - ebx * 0.45, zy - eby * 0.45, "#fff6cf");
    face(zx, zy, "#fbe07a");
    top = by + zy - h;
  } else {
    const r = 0.12 * S;
    ctx.fillStyle = "rgba(20, 12, 4, 0.32)";
    ctx.beginPath(); ctx.ellipse(bx + ebx * 2.2, by + eby * 2.2 + r * 0.25, r * 1.02, r * 0.78, 0, 0, Math.PI * 2); ctx.fill();
    ctx.save();
    ctx.translate(bx, by);
    if (sp > 0.05) { const a = Math.atan2(vy, vx); ctx.rotate(a); ctx.scale(1 + Math.min(0.35, sp * 0.1), 1 - Math.min(0.2, sp * 0.05)); ctx.rotate(-a); }
    ctx.fillStyle = "#d9961c"; ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#f4c444"; ctx.beginPath(); ctx.arc(-r * 0.1 - ebx * 0.4, -r * 0.16 - eby * 0.4, r * 0.86, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#fff3c4"; ctx.beginPath(); ctx.ellipse(-r * 0.38, -r * 0.42, r * 0.26, r * 0.17, -0.6, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    top = by - r;
  }
  // 要撞了：锅边被撞的那一侧亮一个黄箭头，越来越近；撞上时锅边冒几道线
  const w = sim.warn;
  if (w) {
    const m = Math.hypot(w.x, w.y) || 1, kx = w.x / m, ky = w.y / m;
    if (warnRim.step !== w.step) warnRim = { step: w.step, r: rimDist(pan, -kx, -ky) };
    const p = Math.min(1, Math.max(0, 1 - (w.step - sim.step) / KNOCK_WARN));
    const rr = warnRim.r + RIM * 0.6;
    drawKnockArrow(scr(-kx * rr, -ky * rr, gx, gy), scr(kx, ky), scr(0, 0), p, now);
  }
  if (hitRim && hitAt >= 0) {
    const t = (now - hitAt) / 280;
    if (t < 1) {
      const [hx, hy] = scr(hitRim[0], hitRim[1], gx, gy), [ax, ay] = scr(0, 0);
      let dx = hx - ax, dy = hy - ay; const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
      ctx.strokeStyle = "#2b2620"; ctx.lineWidth = 5 * K; ctx.lineCap = "round"; ctx.globalAlpha = 1 - t;
      for (const a of [-0.7, 0, 0.7]) {
        const c = Math.cos(a), sn = Math.sin(a), ux2 = dx * c - dy * sn, uy2 = dx * sn + dy * c;
        const r0 = (0.1 + 0.12 * t) * S, r1 = r0 + 0.12 * S * (1 - t * 0.5);
        ctx.beginPath(); ctx.moveTo(hx + ux2 * r0, hy + uy2 * r0); ctx.lineTo(hx + ux2 * r1, hy + uy2 * r1); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
  }
  // 常驻的摇杆：显示锅想往哪歪（手指和陀螺仪加在一起）
  const L = view();
  drawStick(L.sx, L.sy, target[0], target[1], L.sr);
}

// 从锅中心往 (dx, dy) 走，最远的锅底在多远（锅的坐标）
function rimDist(p: Pan, dx: number, dy: number) {
  for (let r = SPAN * 1.42; r > 0; r -= CELL * 0.5) {
    const i = Math.floor((dx * r + SPAN) / CELL), j = Math.floor((dy * r + SPAN) / CELL);
    if (i >= 0 && j >= 0 && i < GRID && j < GRID && p.inside[j * GRID + i]) return r;
  }
  return 0.5;
}

// 预告箭头：黄油色的厚箭头，从锅外朝锅里指；tip 是锅边那一点，dir/at0 用来算屏幕上的方向；p 是 0→1 快撞上了
function drawKnockArrow(tip: [number, number], dirEnd: [number, number], at0: [number, number], p: number, now: number) {
  let dx = dirEnd[0] - at0[0], dy = dirEnd[1] - at0[1];
  const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
  const s = Math.max(56 * K, view().S * 0.38) * (p > 0.6 ? 1 + 0.07 * Math.sin(now / 45) : 1);
  const gap = s * (0.15 + 1.1 * (1 - p) * (1 - p)); // 从远处靠过来
  let x = tip[0] - dx * gap, y = tip[1] - dy * gap;
  // 别画出屏幕：整个箭头往锅里挪
  const pad = 8 * K;
  for (let i = 0; i < 40; i++) {
    const tx = x - dx * s * 1.1, ty = y - dy * s * 1.1;
    if (tx > pad && tx < W - pad && ty > pad && ty < H - pad) break;
    x += dx * s * 0.08; y += dy * s * 0.08;
  }
  const shape = [[0, 0], [-0.5, 0.42], [-0.5, 0.18], [-1.1, 0.18], [-1.1, -0.18], [-0.5, -0.18], [-0.5, -0.42]];
  const path = (ox: number, oy: number) => {
    ctx.beginPath();
    shape.forEach(([a, b], i) => { const px = x + ox + (dx * a - dy * b) * s, py = y + oy + (dy * a + dx * b) * s; if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
    ctx.closePath();
  };
  ctx.globalAlpha = Math.min(1, p * 5);
  ctx.lineJoin = "round"; ctx.lineWidth = 0.12 * s;
  ctx.fillStyle = ctx.strokeStyle = SHADE; path(5 * K, 9 * K); ctx.fill(); ctx.stroke();
  ctx.fillStyle = ctx.strokeStyle = "#e3b23c"; path(0, 5 * K); ctx.fill(); ctx.stroke();
  ctx.fillStyle = ctx.strokeStyle = "#fbe07a"; path(0, 0); ctx.fill(); ctx.stroke();
  ctx.globalAlpha = 1;
}

// 画在画布上的块：桌上的影子、朝下的侧面、顶面
const SHADE = "rgba(80, 50, 10, 0.11)";
function slab(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, top: string, side: string, d = 4) {
  g.fillStyle = SHADE; g.beginPath(); g.roundRect(x + 5, y + 9, w, h, r); g.fill();
  g.fillStyle = side; g.beginPath(); g.roundRect(x, y + d, w, h, r); g.fill();
  g.fillStyle = top; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill();
}

// 摇杆：浅色圆底座跟着倾斜压扁（高的一边露出侧面），倾斜的方向亮一段黄；深色的摇杆头
function drawStick(x: number, y: number, jx: number, jy: number, R: number) {
  const m = Math.hypot(jx, jy);
  const ex = -jx * R * 0.14, ey = -(jy - VIEW) * R * 0.14;
  ctx.save();
  ctx.translate(x, y);
  if (m > 1e-3) { const a = Math.atan2(jy, jx); ctx.rotate(a); ctx.scale(1 - 0.22 * Math.min(1, m), 1); ctx.rotate(-a); }
  const disc = (dx: number, dy: number, r: number, fill: string) => { ctx.fillStyle = fill; ctx.beginPath(); ctx.arc(dx, dy, r, 0, Math.PI * 2); ctx.fill(); };
  disc(5 * K, 9 * K, R, SHADE);
  for (let i = 6; i >= 1; i--) disc((ex * i) / 6, (ey * i) / 6, R, "#d9c7ab");
  disc(0, 0, R, "#fffaf2");
  ctx.strokeStyle = "#e9dcc8"; ctx.lineWidth = 3 * K;
  ctx.beginPath(); ctx.arc(0, 0, R * 0.8, 0, Math.PI * 2); ctx.stroke();
  if (m > 0.05) {
    const a = Math.atan2(jy, jx);
    ctx.globalAlpha = Math.min(1, 0.25 + m);
    ctx.strokeStyle = "#f2bd3a"; ctx.lineWidth = 7 * K; ctx.lineCap = "round";
    ctx.beginPath(); ctx.arc(0, 0, R * 0.8, a - 0.55, a + 0.55); ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.restore();
  const kx = x + jx * R * 0.62, ky = y + jy * R * 0.62, kr = R * 0.38;
  ctx.strokeStyle = "#2c2f34"; ctx.lineWidth = R * 0.18; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(kx, ky); ctx.stroke();
  for (let i = 5; i >= 1; i--) { ctx.fillStyle = "#24272b"; ctx.beginPath(); ctx.arc(kx + (ex * 0.8 * i) / 5, ky + (ey * 0.8 * i) / 5, kr, 0, Math.PI * 2); ctx.fill(); }
  ctx.fillStyle = "#4d535c"; ctx.beginPath(); ctx.arc(kx, ky, kr, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#6a717b"; ctx.beginPath(); ctx.arc(kx - kr * 0.3, ky - kr * 0.3, kr * 0.3, 0, Math.PI * 2); ctx.fill();
}

// 倒计时：厨房定时器。黄色的一块是还剩的时间，最后 3 秒变红、抖
const dial = $<HTMLCanvasElement>("dial");
const dctx = dial.getContext("2d")!;
function drawDial(left: number, frac: number, now: number) {
  const size = dial.clientWidth || 96, px = Math.round(size * DPR);
  if (dial.width !== px) { dial.width = px; dial.height = px; }
  const g = dctx, k = (size * DPR) / 96;
  g.setTransform(k, 0, 0, k, 0, 0);
  g.clearRect(0, 0, 96, 96);
  const low = left < 3 && phase === "playing";
  const x = 44 + (low ? Math.sin(now * 0.05) * 2 : 0), y = 42, r = 36;
  const disc = (dx: number, dy: number, rr: number, fill: string) => { g.fillStyle = fill; g.beginPath(); g.arc(dx, dy, rr, 0, Math.PI * 2); g.fill(); };
  disc(x + 4, y + 7, r, SHADE);
  for (let i = 5; i >= 1; i--) disc(x, y + i, r, "#d9c7ab");
  disc(x, y, r, "#fffaf2");
  g.strokeStyle = "#e2d6c3"; g.lineWidth = 2;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    g.beginPath(); g.moveTo(x + Math.cos(a) * r * 0.8, y + Math.sin(a) * r * 0.8); g.lineTo(x + Math.cos(a) * r * 0.92, y + Math.sin(a) * r * 0.92); g.stroke();
  }
  if (frac > 0) {
    g.fillStyle = low ? "#c8412f" : "#f2bd3a";
    g.beginPath(); g.moveTo(x, y); g.arc(x, y, r * 0.72, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2); g.closePath(); g.fill();
  }
  disc(x, y + 3, r * 0.44, "#2c2f34");
  disc(x, y, r * 0.44, "#3c4149");
  g.fillStyle = "#fffaf2"; g.font = `700 14px ${getComputedStyle(document.body).fontFamily}`; g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(left.toFixed(1), x, y + 1);
}

// ---------- 输入 ----------
let drag: { id: number; ax: number; ay: number; type: string } | null = null;
const dragRadius = () => Math.max(50, Math.min(W, H) * 0.16);
// 手指和陀螺仪一起管：两边的倾斜相加，最多歪到底
const unit = (x: number, y: number): [number, number] => {
  const m = Math.sqrt(x * x + y * y);
  return m > 1 ? [x / m, y / m] : [x, y];
};
const combined = () => unit(dragVec[0] + gyroVec[0], dragVec[1] + gyroVec[1]);
function setPart(part: "drag" | "gyro", x: number, y: number, source: string, trusted: boolean) {
  if (part === "drag") dragVec = unit(x, y); else gyroVec = unit(x, y);
  const [tx, ty] = combined();
  if (tx !== target[0] || ty !== target[1]) targetChanged = true;
  target = [tx, ty];
  if (trusted) { eventSince = true; lastSource = source; }
}
const app = $("app");
app.addEventListener("pointerdown", (e) => {
  if ((e.target as HTMLElement).closest(".card, #tune, #tune-btn, button, input")) return;
  if (local.bot) return;
  drag = { id: e.pointerId, ax: e.clientX, ay: e.clientY, type: e.pointerType || "mouse" };
  try { app.setPointerCapture(e.pointerId); } catch {}
  setPart("drag", 0, 0, drag.type, e.isTrusted);
});
app.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const R = dragRadius();
  setPart("drag", (e.clientX - drag.ax) / R, (e.clientY - drag.ay) / R, drag.type, e.isTrusted);
});
const release = (e: PointerEvent) => {
  if (!drag || e.pointerId !== drag.id) return;
  setPart("drag", 0, 0, drag.type, e.isTrusted);
  drag = null;
};
app.addEventListener("pointerup", release);
app.addEventListener("pointercancel", release);

let gyroBase: [number, number] | null = null;
let gyroNow: [number, number] = [0, 0];
let gyroOn = false; // 拿到权限、开始收方向了
// 有陀螺仪的触屏设备才用（电脑上只用鼠标拖）
const hasGyro = "DeviceOrientationEvent" in window && matchMedia("(pointer: coarse)").matches;
const gyroActive = () => hasGyro && local.gyro && gyroOn && !local.bot;
function onOrient(e: DeviceOrientationEvent) {
  if (e.beta == null || e.gamma == null) return;
  gyroNow = [e.gamma, e.beta];
  if (!gyroActive()) return;
  if (!gyroBase) gyroBase = [e.gamma, e.beta];
  setPart("gyro", (e.gamma - gyroBase[0]) / 25, (e.beta - gyroBase[1]) / 25, "gyro", e.isTrusted);
}
async function enableGyro() {
  const D = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
  if (!D) return "这个浏览器没有陀螺仪。";
  if (typeof D.requestPermission === "function") {
    try { if ((await D.requestPermission()) !== "granted") return "没有拿到陀螺仪的权限。"; } catch { return "陀螺仪要在 https 的网页里、点按钮之后才能打开。"; }
  }
  if (!gyroOn) { window.addEventListener("deviceorientation", onOrient); gyroOn = true; }
  return null;
}

// ---------- 主循环 ----------
function sampleInput() {
  if (!sim) return;
  if (bot) {
    const [gx, gy] = bot(sim);
    target = [gx, gy];
    targetChanged = true;
    lastSource = "bot";
  }
  if (targetChanged && !eventSince) noevent++;
  sourceCount[eventSince || bot ? lastSource : "idle"] = (sourceCount[eventSince || bot ? lastSource : "idle"] || 0) + 1;
  targetChanged = false;
  eventSince = false;
  prevQ = quantize(target[0], target[1], prevQ);
  ops.push(prevQ[0], prevQ[1]);
  sim.setInput(prevQ[0], prevQ[1]);
}

function frame(now: number) {
  if (phase === "countdown" && now >= countdownEnd) {
    phase = "playing";
    startPerf = countdownEnd;
    $("countdown").hidden = true;
    // 开始那一刻手机的姿势当作放平
    gyroBase = gyroActive() ? [...gyroNow] : null;
    gyroVec = [0, 0];
    target = combined();
  } else if (phase === "countdown") {
    $("countdown").textContent = `${Math.ceil((countdownEnd - now) / 1000)} 秒后开始`;
  }
  if (phase === "playing" && sim && panMsg) {
    const want = Math.floor(((now - startPerf) / 1000) * HZ);
    let n = 0;
    while (sim.step < want && !sim.done && n < 240) {
      if (sim.step >= panMsg.limitSteps) { localTimeout(); break; }
      if (sim.step % HOLD === 0) sampleInput();
      sim.tick();
      n++;
      if (sim.fresh && sim.fresh.length) paintCells(sim.fresh);
    }
    if (sim.lastJolt !== seenJolt && sim.lastJolt >= 0) {
      seenJolt = sim.lastJolt;
      const i = sim.ji - 1, kx = sim.kx[i], ky = sim.ky[i], m = Math.hypot(kx, ky) || 1;
      shakeDir = [kx / m, ky / m]; shakeAt = now; hitAt = now;
      const r = (warnRim.step === sim.lastJolt ? warnRim.r : rimDist(sim.pan, -kx / m, -ky / m)) + RIM * 0.6;
      hitRim = [(-kx / m) * r, (-ky / m) * r];
      if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(20);
    }
    if (hitAt >= 0 && now - hitAt < 750) trail.push({ x: sim.x, y: sim.y, t: now });
    if (trail.length && now - trail[0].t > 420) trail = trail.filter((p) => now - p.t <= 420);
    if (sim.done && phase === "playing") finishPan();
    updateTime();
  }
  if (sim && phase !== "menu") $("progress").textContent = `涂了 ${Math.min(100, Math.floor((sim.painted / sim.pan.n) * 1000) / 10).toFixed(1)}%`;
  draw(now);
  requestAnimationFrame(frame);
}

function updateTime() {
  if (!sim || !panMsg) return;
  const left = Math.max(0, (panMsg.limitSteps - sim.step) / HZ);
  drawDial(left, left / (panMsg.limitSteps / HZ), performance.now());
}

function mainInput() {
  let input = "none", best = 0;
  for (const [k, v] of Object.entries(sourceCount)) if (k !== "idle" && v > best) { best = v; input = k; }
  return input;
}

function finishPan() {
  phase = "waiting";
  doneSteps = sim!.step;
  send({ t: "done", k: lastAmt.k, ops, input: mainInput(), noevent });
}

// 超时也把操作交上去：不核对，只记下来给统计用
function localTimeout() {
  phase = "waiting";
  send({ t: "timeout", ops, input: mainInput(), noevent });
}

// ---------- 服务发来的 ----------
function onMessage(m: Record<string, any>) {
  switch (m.t) {
    // ---- 红包里：认人、门口 ----
    case "welcome": if (HBM.on) send({ t: "nonce" }); break;
    case "nonce": void identify(m.nonce); break;
    case "hello": onHello(m as Hello); break;
    case "deny": {
      HBM.authed = false; HBM.joining = false;
      gateSay(m.why, m.retry ? ["重试", () => void join(HBM.intent || "play")] : undefined);
      ws?.close();
      break;
    }
    case "closed": HBM.joining = false; gateSay(CLOSED[m.why] ?? "现在开不了新局。"); break;
    case "left": if (HBM.hello) { HBM.hello.left = m.left; HBM.hello.board = m.board ?? HBM.hello.board; renderRules(); renderLeft(); renderBoard(); } break;
    case "elsewhere": {
      HBM.replaced = true; phase = "over"; hideHud();
      showCard({ title: "换到别的网页了", text: "这一局在另一个网页上接着玩，这里不再玩。" });
      break;
    }
    case "pan": {
      panMsg = m as typeof panMsg;
      pan = buildPan(m.pts);
      sim = new Sim(pan, m.start, m.jolts, true);
      covImg = covCtx.createImageData(GRID, GRID);
      paintCells(sim.fresh!);
      covCtx.putImageData(covImg, 0, 0);
      ops = []; prevQ = [0, 0]; gyroVec = [0, 0]; target = combined(); noevent = 0; targetChanged = false; eventSince = false;
      for (const k of Object.keys(sourceCount)) delete sourceCount[k];
      amounts = []; lastAmt = { k: 0, v: m.base };
      seenJolt = -1; shakeAt = -1; hitAt = -1; hitRim = null; trail = []; warnRim = { step: -1, r: 1 };
      total = m.total; chances = m.chances;
      // 脚本替人玩只给本机用：正式打包时 NODE_ENV 是 production，这一句和整个 bot.ts 都不在包里
      if (process.env.NODE_ENV !== "production") bot = (local.bot && !HBM.on) || window.BUTTER?.bot ? greedy() : null;
      countdownEnd = performance.now() + m.delayMs;
      phase = "countdown";
      hideCard();
      $("menu").hidden = true;
      $("countdown").hidden = false;
      showHud();
      $("pan-name").textContent = `第 ${m.stage} 锅`;
      $("pan-shape").textContent = m.shapeName;
      renderChances();
      $("total").textContent = money(total);
      updateTime();
      renderAmount();
      break;
    }
    case "amt": {
      if (phase !== "countdown" && phase !== "playing") break;
      if (m.k < lastAmt.k && amounts.length) break;
      lastAmt = { k: m.k, v: m.v };
      amounts.push({ k: m.k, v: m.v, at: performance.now() });
      if (amounts.length > 60) amounts.shift();
      renderAmount();
      break;
    }
    case "ok": {
      phase = "result";
      total = m.total;
      $("total").textContent = money(total);
      const end = m.capped ? "cap" : (m.ends as string | null);
      showCard({
        title: end === "cap" ? "涂满了，已经拿到每人最多" : end === "empty" ? "涂满了，游戏里的奖励分完了" : "涂满了",
        big: `+${money(m.amount)}`,
        text: `用了 ${(m.steps / HZ).toFixed(1)} 秒，已得 ${money(total)}。${m.late > 0 ? `网络慢了 ${(m.late / 1000).toFixed(1)} 秒，这一锅最多按基线 ${money(m.base)} 记。` : ""}${m.wanted > m.amount ? "游戏里只剩这么多了。" : ""}`,
        data: statsLine(m.stats),
        main: end ? undefined : ["下一锅", () => send({ t: "next" })],
        alt: end ? undefined : ["领取并结束", () => send({ t: "cashout" })],
      });
      break;
    }
    case "bad": {
      phase = "result";
      chances = m.chances ?? chances;
      renderChances();
      if (m.counted && chances <= 0) break; // 机会用完：接着就是结束
      showCard({ title: "这一锅没通过核对", big: "不算", bad: true, text: `原因：${m.reason}。${m.counted ? `扣了一次机会，还剩 ${chances} 次，` : "不扣机会，"}可以重来这一锅。`, data: statsLine(panStats(ops, sim?.knocks() ?? [])), main: ["重来这一锅", () => send({ t: "next" })], alt: ["领取并结束", () => send({ t: "cashout" })] });
      break;
    }
    case "timeout": {
      phase = "result";
      chances = m.chances;
      renderChances();
      if (m.chances > 0) showCard({ title: "超时了", big: "没涂满", bad: true, text: `扣了一次机会，还剩 ${m.chances} 次。重来这一锅，时间和刚才一样。`, main: ["重来这一锅", () => send({ t: "next" })], alt: ["领取并结束", () => send({ t: "cashout" })] });
      break;
    }
    case "over": {
      phase = "over";
      if (HBM.on) { overHb(m); break; }
      const why = OVER_WHY;
      showCard({
        title: "结束了",
        big: money(m.total),
        text: `${why[m.reason] ?? ""}这是试玩，不发钱。`,
        list: (m.pans as { stage: number; shape: string; result: string; amount: number; seconds: number }[]).map((p) => `第 ${p.stage} 锅 ${p.shape}：${p.result === "ok" ? `${p.seconds.toFixed(1)} 秒，+${money(p.amount)}` : "超时"}`),
        main: ["再玩一次", () => { hideCard(); showMenu(); }],
        alt: ["看统计", () => window.open("/stats", "_blank")],
      });
      break;
    }
  }
}

function statsLine(s: { jolts: number; toward: number; halfRise: number | null; jerk: number; sat: number }) {
  if (!local.data) return "";
  return `碰了 ${s.jolts} 次，碰后 0.07 秒内朝抵消方向变的 ${s.toward} 次；纠正升到一半 ${s.halfRise == null ? "—" : `${s.halfRise.toFixed(2)} 秒`}；急变 ${s.jerk.toFixed(3)}；打满 ${(s.sat * 100).toFixed(0)}%；没有输入事件却在变 ${noevent} 次`;
}

// ---------- 金额：这一锅奖励，只显示数字 ----------
function renderAmount() {
  if (!panMsg) return;
  $("amount-num").textContent = money(lastAmt.v);
}

// ---------- 红包 ----------
// 门口（开始页）：登录、范围、领过没有看红包页（hb.me()）；点开始时才 hb.identity()（第一次会问他），
// 玩过的回来直接认人（不会再问），接着玩或者领取。结束时服务签好凭证，马上 hb.submit() 替他领。
declare global { interface Window { hb?: any; BUTTER?: { svc?: string; site?: string; bot?: boolean } } }
type RunInfo = { state: "playing" | "over"; total: number; chances: number; stage: number; voucher: string | null };
type BoardRow = { id: string; name: string; total: number; pans: number; state: "playing" | "unclaimed" | "claimed" };
type Hello = { left: number; pool: number; unit: string; step: string; closesAt: number | null; paused: boolean; why: string | null; settings: Settings; run: RunInfo | null; me: string; board: BoardRow[] };
const HBM = {
  on: false, id: "", params: {} as Record<string, unknown>, hello: null as Hello | null,
  intent: "" as "" | "play" | "look", joining: false, authed: false, replaced: false, claiming: false,
  peek: [] as BoardRow[],
};
const OVER_WHY: Record<string, string> = {
  cashout: "你选了领取并结束。", chances: "机会用完了。", cap: "已经拿到每人最多。", empty: "游戏里的奖励分完了。",
  closing: "快截止了，游戏停了。", ended: "红包已经结束了。", closed: "连接断了。",
};
const CLOSED: Record<string, string> = { empty: "游戏里的奖励已经分完了。", closing: "快截止了，不再开新局。", ended: "红包已经结束了。" };
const playedKey = () => `butter.hb.${HBM.id}`;

async function bootHb(site: string) {
  if (window.parent === window) return false;
  if (!window.hb) {
    const ok = await new Promise<boolean>((done) => {
      const el = document.createElement("script");
      el.src = `${site}/sdk/v1.js`;
      el.onload = () => done(!!window.hb);
      el.onerror = () => done(false);
      document.head.appendChild(el);
    });
    if (!ok) return false;
  }
  let r: { hongbao: { id: string; params?: Record<string, unknown>; unit?: string; step?: string } };
  try { r = await window.hb.ready(); } catch { return false; }
  HBM.on = true;
  HBM.id = r.hongbao.id;
  HBM.params = r.hongbao.params ?? {};
  setUnit(r.hongbao.unit ?? "LDC", r.hongbao.step ?? "0.01");
  local.bot = false; local.data = false;
  showGyro();
  $("menu").classList.add("hb");
  renderRules();
  window.hb.on("me", () => { if (phase === "menu" && !HBM.joining && !HBM.authed) void gate(); });
  await gate();
  return true;
}

/** 门口：只看红包页的（不连服务）；玩过的直接连上看他那一局 */
async function gate() {
  phase = "menu";
  hideHud(); hideCard();
  $("menu").hidden = false;
  void peekBoard();
  const me = await window.hb.me();
  if (!me.signedIn) return gateSay("登录以后才能玩。", ["登录", () => window.hb.login()]);
  if (me.settled) return gateSay(me.claim ? `你已经领取了 ${me.claim.amount} ${me.claim.unit}。` : "你已经领取过了。");
  if (me.open === false && me.why === "not_in_scope") return gateSay("你不在这个红包的领取范围内。");
  if (me.open === false && me.why === "not_open") return gateSay("红包还没开放。");
  if (localStorage.getItem(playedKey())) return join("look");
  if (me.open === false && me.why === "ended") return gateSay("红包已经结束了。");
  gateSay("", ["开始", () => void join("play")]);
}

function gateSay(text: string, btn?: [string, () => void]) {
  if (phase !== "menu") { phase = "menu"; pan = null; sim = null; hideHud(); hideCard(); }
  $("menu").hidden = false;
  const say = $("menu-say");
  say.textContent = text;
  say.hidden = !text;
  $("menu-note").textContent = "";
  const b = $<HTMLButtonElement>("start");
  b.hidden = !btn;
  b.disabled = false;
  if (btn) {
    b.textContent = btn[0];
    b.onclick = () => { b.disabled = true; setTimeout(() => { b.disabled = false; }, 1500); btn[1](); };
  }
}

/** 发红包的人定的规则；认过人以后加上游戏里还剩 */
function renderRules() {
  const p = HBM.hello?.settings ?? HBM.params;
  const base = Number(p.base ?? 50), dyn = p.dynamic !== false && p.dynamic !== "off";
  const cap = Number(p.cap ?? 0);
  const rows: [string, string][] = [
    ["每锅奖励", dyn ? `${money(Math.max(1, Math.round(base * 0.3)))}–${money(Math.round(base * 2))} ${cur.unit}，涂满那一刻是多少拿多少` : `${money(base)} ${cur.unit}`],
    ["机会", `${p.chances ?? 2} 次，超时用掉一次`],
    ["每人最多", cap > 0 ? `${money(cap)} ${cur.unit}` : "不限"],
    ["难度", p.difficulty === "hard" ? "困难" : "简单"],
    ["锅的顺序", p.order === "ladder" ? "由易到难" : "随机"],
  ];
  if (HBM.hello) rows.push(["游戏里还剩", `${money(HBM.hello.left)} ${cur.unit}`]);
  const el = $("hb-rules");
  el.innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
  el.hidden = false;
}
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const BOARD_STATE = { playing: "在玩", unclaimed: "还没领", claimed: "已领" };
/** 排行榜：开始页规则下面一份，结束卡片里一份 */
function renderBoard() {
  const rows = HBM.hello?.board ?? HBM.peek;
  const html = rows.length
    ? `<h4>这个红包里已得最多</h4><ol>${rows.map((r, i) => `<li class="${r.id === HBM.hello?.me ? "me" : ""}"><span class="n">${i + 1}</span><span class="who">${esc(r.name)}</span><span class="amt">${money(r.total)} ${esc(cur.unit)}</span><small>涂满 ${r.pans} 锅 · ${BOARD_STATE[r.state]}</small></li>`).join("")}</ol>`
    : "";
  for (const id of ["hb-board", "card-board"]) $(id).innerHTML = html;
  $("hb-board").hidden = !rows.length;
  $("card-board").hidden = !rows.length || !HBM.on || phase !== "over";
}
function renderLeft() {
  const el = $("left-line");
  el.hidden = !HBM.hello;
  if (HBM.hello) $("left-num").textContent = money(HBM.hello.left);
}

/** 还没认人时先看排行榜（公开的） */
async function peekBoard() {
  const svc = window.BUTTER?.svc;
  const base = svc ? svc.replace(/^ws/, "http").replace(/\/ws$/, "") : "";
  try {
    const r = await (await fetch(`${base}/api/board?hb=${encodeURIComponent(HBM.id)}`)).json();
    if (HBM.hello) return; // 认过人以后用服务推过来的
    HBM.peek = r.board ?? [];
    renderBoard();
  } catch { /* 看不到就算了 */ }
}

/** 连服务、认人。play：认完就开始（或接着玩）；look：认完看看他那一局 */
async function join(intent: "play" | "look") {
  HBM.intent = intent;
  HBM.joining = true;
  // 陀螺仪要在点按里要权限（iPhone 要点一下才给）；拿不到也照样开始，只用手指拖
  if (intent === "play" && hasGyro && local.gyro) {
    const err = await enableGyro();
    if (err) { local.gyro = false; showGyro(); toast(`${err}先用手指拖。`); }
  }
  if (HBM.authed && ws?.readyState === 1) { if (intent === "play") send({ t: "play" }); return; }
  gateSay("正在连接…");
  connect();
}

async function identify(nonce: string) {
  const id = await window.hb.identity({ nonce });
  if (!id.identified) {
    HBM.joining = false;
    ws?.close();
    if (id.reason === "login") return gateSay("登录以后才能玩。", ["登录", () => window.hb.login()]);
    if (id.reason === "denied") return gateSay("要允许涂黄油确认你是谁，才能开始。", ["重试", () => void join(HBM.intent || "play")]);
    return gateSay(id.message || "没能确认你是谁，请重试。", ["重试", () => void join(HBM.intent || "play")]);
  }
  send({ t: "auth", token: id.token });
}

function onHello(m: Hello) {
  HBM.authed = true;
  HBM.joining = false;
  HBM.hello = m;
  setUnit(m.unit, m.step);
  maxChances = Number(m.settings.chances);
  renderRules();
  renderLeft();
  renderBoard();
  const run = m.run;
  if (run?.state === "over") {
    if (run.voucher) return void claim(run.voucher, run.total, null);
    return gateSay(`这一局已经结束了，没有拿到奖励。`);
  }
  if (HBM.intent === "play") {
    if (!run && m.paused) return gateSay("红包暂停领取了，请稍后再来。");
    if (!run && m.why) return gateSay(CLOSED[m.why] ?? "现在开不了新局。");
    localStorage.setItem(playedKey(), "1");
    $("menu").hidden = true;
    return send({ t: "play" });
  }
  if (run) return gateSay(`你玩到第 ${run.stage} 锅，还有 ${run.chances} 次机会，已得 ${money(run.total)} ${cur.unit}。`, ["接着玩", () => void join("play")]);
  if (m.why) return gateSay(CLOSED[m.why] ?? "现在开不了新局。");
  gateSay("", ["开始", () => void join("play")]);
}

function overHb(m: Record<string, any>) {
  hideHud();
  const list = (m.pans as { stage: number; shape: string; result: string; amount: number; seconds: number }[]).map((p) => `第 ${p.stage} 锅 ${p.shape}：${p.result === "ok" ? `${p.seconds.toFixed(1)} 秒，+${money(p.amount)}` : "超时"}`);
  const why = OVER_WHY[m.reason] ?? "";
  if (!m.voucher) return showCard({ title: "结束了", big: money(0), text: `${why}这一局没有拿到奖励。`, list });
  void claim(m.voucher, m.total, { why, list });
}

/** 把凭证交给判定器领取；冷却、忙、页面没在显示就过一会儿再交 */
async function claim(voucher: string, amount: number, o: { why: string; list: string[] } | null) {
  if (HBM.claiming) return;
  HBM.claiming = true;
  phase = "over";
  $("menu").hidden = true;
  const say = (text: string, main?: [string, () => void]) => showCard({ title: "结束了", big: money(amount), text: `${o?.why ?? ""}${text}`, list: o?.list, main });
  const again = () => void claim(voucher, amount, o);
  say("正在领取…");
  let r: Record<string, any>;
  try { r = await window.hb.submit(voucher); } catch { r = { judged: false, reason: "error" }; }
  HBM.claiming = false;
  if (r.judged) {
    localStorage.removeItem(playedKey());
    if (r.claimed) send({ t: "claimed" });
    return say(r.claimed ? `领到了 ${r.amount} ${r.unit}。` : r.reply || "已经交上去了。");
  }
  const wait = { cooldown: 0, busy: 3, try_later: 5, judge_failed: 3, unconfirmed: 5, away: 5 }[r.reason as string];
  if (wait !== undefined) {
    setTimeout(again, Math.max(1, r.seconds ?? wait) * 1000);
    return say("过一会儿自动再领…");
  }
  if (r.reason === "already_claimed") { localStorage.removeItem(playedKey()); return say("你已经领取过了。"); }
  if (r.reason === "login") return say("登录以后才能领取。", ["领取", again]);
  if (r.reason === "denied") return say("要允许涂黄油替你提交，才能领取。", ["领取", again]);
  if (r.reason === "human_check") return say("要先完成人机验证，才能领取。", ["领取", again]);
  if (r.reason === "ended") return say("红包已经结束了，没能领取。");
  say(r.message || "没有领取成功。", ["再领一次", again]);
}

// ---------- 界面 ----------
function renderChances() {
  $("chances").innerHTML = Array.from({ length: maxChances }, (_, i) => `<i class="${i < chances ? "" : "lost"}"></i>`).join("");
}
function showHud() {
  for (const id of ["hud", "timer"]) $(id).hidden = false;
  layoutCache = null;
  renderAmount();
}
function hideHud() { for (const id of ["hud", "timer", "countdown"]) $(id).hidden = true; }

type CardOpts = { title: string; big?: string; bad?: boolean; text?: string; data?: string; list?: string[]; main?: [string, () => void]; alt?: [string, () => void] };
function showCard(o: CardOpts) {
  $("card-title").textContent = o.title;
  $("card-big").textContent = o.big ?? "";
  $("card-big").className = `big${o.bad ? " bad" : ""}`;
  $("card-big").hidden = !o.big;
  $("card-text").textContent = o.text ?? "";
  $("card-data").textContent = o.data ?? "";
  $("card-data").hidden = !o.data;
  $("card-list").innerHTML = (o.list ?? []).map((x) => `<li>${x}</li>`).join("");
  for (const [id, a] of [["card-main", o.main], ["card-alt", o.alt]] as const) {
    const b = $<HTMLButtonElement>(id);
    b.hidden = !a;
    if (a) { b.textContent = a[0]; b.onclick = () => { b.onclick = null; a[1](); }; }
  }
  $("card").hidden = false;
  if (HBM.on) renderBoard();
}
function hideCard() { $("card").hidden = true; }

function seg(id: string, value: string, onPick: (v: string) => void) {
  const el = $(id);
  const paint = (v: string) => el.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
  paint(value);
  el.onclick = (e) => { const b = (e.target as HTMLElement).closest("button"); if (b?.dataset.v) { paint(b.dataset.v); onPick(b.dataset.v); } };
}

function showMenu() {
  phase = "menu";
  pan = null; sim = null;
  hideHud();
  $("menu").hidden = false;
  for (const id of ["title-tag", "f-name-wrap", "menu-settings", "stats-link", "start", "tune-btn"]) $(id).hidden = false;
  $("start").textContent = "开始";
  $("start").onclick = trialStart;
  $<HTMLInputElement>("f-name").value = local.name;
  seg("f-difficulty", String(settings.difficulty), (v) => { settings.difficulty = v; saveSettings(); });
  const orderHint = (v: string) => { $("f-order-hint").textContent = v === "random" ? "每锅从全部锅里随便抽。" : "前两锅是圆的、方的这类，第三、四锅有凹进去的，第五锅起是最怪的。"; };
  seg("f-order", String(settings.order), (v) => { settings.order = v; saveSettings(); orderHint(v); });
  orderHint(String(settings.order));
  const dynHint = (v: string) => {
    $("f-dynamic-hint").textContent = v === "on"
      ? `金额在基线的 ${settings.amtLo} 到 ${settings.amtHi} 倍之间一直跳，涂满那一刻是多少就记多少。`
      : "每涂满一锅都给基线这么多。";
  };
  seg("f-dynamic", String(settings.dynamic), (v) => { settings.dynamic = v; saveSettings(); dynHint(v); });
  dynHint(String(settings.dynamic));
  $<HTMLInputElement>("f-chances").value = String(settings.chances);
  $<HTMLInputElement>("f-base").value = money(Number(settings.base));
  $<HTMLInputElement>("f-cap").value = Number(settings.cap) > 0 ? money(Number(settings.cap)) : "";
  $("menu-note").textContent = "";
}

async function trialStart() {
  local.name = $<HTMLInputElement>("f-name").value.trim();
  localStorage.setItem("butter.name", local.name);
  if (!local.name) { $("menu-note").textContent = "先填一个名字，统计里好区分是谁玩的。"; return; }
  settings.chances = Math.max(1, Math.min(9, Math.round(Number($<HTMLInputElement>("f-chances").value) || 2)));
  settings.base = Math.max(1, Math.round(Number($<HTMLInputElement>("f-base").value) * 100) || 50);
  const capText = $<HTMLInputElement>("f-cap").value.trim();
  settings.cap = capText === "" ? 0 : Math.max(1, Math.round(Number(capText) * 100) || 0);
  saveSettings();
  // 陀螺仪开着就在这次点按里要权限（iPhone 要点一下才给）；拿不到也照样开始，只用手指拖
  if (hasGyro && local.gyro && !local.bot) {
    const err = await enableGyro();
    if (err) { local.gyro = false; showGyro(); toast(`${err}先用手指拖。`); }
  }
  maxChances = Number(settings.chances);
  $("menu").hidden = true;
  send({ t: "start", name: local.name, settings });
}

function buildTune() {
  const box = $("tune-fields");
  box.innerHTML = "";
  for (const [key, label, step] of TUNE) {
    const row = document.createElement("label");
    row.className = "num";
    row.innerHTML = `<span>${label}</span>`;
    const inp = document.createElement("input");
    inp.type = "number"; inp.step = String(step); inp.value = String(settings[key]);
    inp.onchange = () => { const v = Number(inp.value); if (Number.isFinite(v)) { settings[key] = v; saveSettings(); } };
    row.appendChild(inp);
    box.appendChild(row);
  }
  seg("t-butter", local.butter, (v) => { local.butter = v; localStorage.setItem("butter.butter", v); });
  const only = $<HTMLSelectElement>("t-only");
  only.value = String(settings.only ?? "");
  only.onchange = () => { settings.only = only.value; saveSettings(); };
  const botBox = $<HTMLInputElement>("t-bot"), dataBox = $<HTMLInputElement>("t-data");
  botBox.checked = local.bot; dataBox.checked = local.data;
  botBox.onchange = () => { local.bot = botBox.checked; localStorage.setItem("butter.bot", local.bot ? "1" : "0"); showGyro(); };
  dataBox.onchange = () => { local.data = dataBox.checked; localStorage.setItem("butter.data", local.data ? "1" : "0"); };
}
$("tune-btn").onclick = () => { $("tune").hidden = !$("tune").hidden; };

// 陀螺仪开关：随时能开能关，开的时候这一刻的姿势当作放平
const gyroBtn = $<HTMLButtonElement>("gyro-btn");
function showGyro() {
  gyroBtn.hidden = !hasGyro || local.bot;
  layoutCache = null;
  gyroBtn.textContent = local.gyro ? "陀螺仪：开" : "陀螺仪：关";
  gyroBtn.classList.toggle("primary", local.gyro);
  gyroBtn.setAttribute("aria-pressed", String(local.gyro));
}
gyroBtn.onclick = async (e) => {
  if (!local.gyro) {
    const err = await enableGyro();
    if (err) { toast(err); return; }
  }
  local.gyro = !local.gyro;
  localStorage.setItem("butter.gyro", local.gyro ? "on" : "off");
  gyroBase = null;
  gyroVec = [0, 0];
  const [tx, ty] = combined();
  if (tx !== target[0] || ty !== target[1]) targetChanged = true;
  target = [tx, ty];
  if (e.isTrusted) eventSince = true;
  showGyro();
};
showGyro();

let toastTimer = 0;
function toast(text: string) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { t.hidden = true; }, 3500);
}
$("t-reset").onclick = () => { settings = { ...defaults }; saveSettings(); buildTune(); showMenu(); };

async function boot() {
  resize(); // 样式表加载好以后再量一次根字号
  requestAnimationFrame(frame);
  const cfg: { site?: string; hb?: boolean; trial?: boolean } = window.BUTTER
    ? { site: window.BUTTER.site, hb: true, trial: false }
    : await fetch("/api/config").then((r) => r.json()).catch(() => ({}));
  if (cfg.hb && cfg.site && (await bootHb(cfg.site))) return;
  if (!cfg.trial) {
    showCard({ title: "涂黄油", text: "这是红包里的玩法，请到红包页里打开玩。" });
    return;
  }
  defaults = await (await fetch("/api/defaults")).json();
  const shapes: { id: string; name: string }[] = await (await fetch("/api/shapes")).json();
  for (const sh of shapes) $("t-only").insertAdjacentHTML("beforeend", `<option value="${sh.id}">${sh.name}</option>`);
  let saved: Settings = {};
  try { saved = JSON.parse(localStorage.getItem("butter.settings") || "{}"); } catch {}
  // 默认值改过：存下来的设置都不要了，按新的默认值来
  if (localStorage.getItem("butter.settingsV") !== SETTINGS_V) {
    saved = {};
    localStorage.removeItem("butter.settings");
    localStorage.setItem("butter.settingsV", SETTINGS_V);
  }
  settings = { ...defaults, ...saved };
  buildTune();
  showMenu();
  connect();
}
boot();

// 调试用
(window as unknown as { butter: unknown }).butter = { get sim() { return sim; }, get phase() { return phase; }, CELL, frame: (now: number) => frame(now) };

export {};
