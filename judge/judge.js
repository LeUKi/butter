// 涂黄油：游戏在作者的服务上跑（发锅、核对、记钱、管预算），判定器只验服务签的领取凭证。
// 做法见开发包 AGENTS.md「中大型游戏：游戏放在自己的服务上」；服务在 ../server/src（hub.ts 管红包，voucher.ts 签凭证）。
//
// 凭证：v1.<开放时间毫秒>.<LINUX DO ID>.<金额（最小单位）>.<钥匙>.<签名>
// - 一人一张：这一局结束时签，金额是他这一局一共得的；之后再要回同一张。手里没有奖励的不签。
// - 签名 ES256（P-256），对前面几段签；公钥按钥匙编号查。
// - 这里的公钥是本机开发用的；服务启动时把它换成自己那把钥匙的，测试凭证也重签，发布时从 <网页>/judge/judge.js 取。

/** @typedef {import("./judge").Submission} Submission */

export const meta = {
  name: "涂黄油",
  description: "歪锅让黄油流满整只锅，涂满一锅拿一份，越往后时间越少",
  page: "https://butter.lafi.sh/",
  // 三方积分红包也能用：所有金额都是多少个最小单位（服务按红包信息的 units 记账、签凭证）
  points: true,
};

export const params = [
  { key: "base", label: "每锅奖励", hint: "涂满一锅拿多少；开着动态奖励时是跳动金额的基线", type: "money", min: 1, default: 50 },
  { key: "chances", label: "机会次数", hint: "超时一次用掉一次，用完就结束", type: "integer", min: 1, max: 9, default: 2 },
  { key: "dynamic", label: "动态奖励", hint: "金额在每锅奖励的 0.3 到 2 倍之间一直跳，涂满那一刻是多少就拿多少", type: "switch", default: true },
  {
    key: "difficulty",
    label: "难度",
    type: "choice",
    default: "easy",
    options: [
      { value: "easy", label: "简单" },
      { value: "hard", label: "困难", hint: "每锅的时间更少，往后减得更快" },
    ],
  },
  {
    key: "order",
    label: "锅的顺序",
    type: "choice",
    default: "random",
    options: [
      { value: "random", label: "随机", hint: "每锅从全部锅里随便抽" },
      { value: "ladder", label: "由易到难", hint: "先出圆的、方的，往后是有凹口的和最怪的" },
    ],
  },
  { key: "cap", label: "每人最多", hint: "一个人最多拿多少，拿到就结束；不填就是不限", type: "money", min: 1, required: false },
];

export const hongbao = {
  title: "涂黄油",
  total: { default: 2000 },
  prompt: "在网页里玩，玩完网页会替你领取",
  deadline: { value: 2, unit: "hours" },
  pageAutoOpen: true,
  note: "[打开涂黄油开始玩](#附带网页)\n歪锅让黄油流满整只锅。涂满一锅拿一份，越往后时间越少；超时用掉一次机会，用完就结束。\n奖励先到先得，游戏里分完就停。玩完网页会替你领取；截止前没领的，退回给发红包的人。",
};

/** 按最小单位写金额（explain、check 拿不到 tools） */
const money = (hb, v) => {
  const step = hb.step ?? "0.01";
  const d = step.includes(".") ? step.split(".")[1].length : 0;
  return `${(v * Number(step)).toFixed(d)} ${hb.unit ?? "LDC"}`;
};

export function check(params, hb) {
  const out = [];
  if (params.base > hb.total) out.push({ key: "base", message: "每锅奖励不能超过奖池" });
  if (params.cap != null && params.cap < params.base) out.push({ key: "cap", message: "每人最多不能少于每锅奖励" });
  return out;
}

export function explain(params, hb) {
  const fmt = (v) => money(hb, v);
  const each = params.dynamic === false
    ? `涂满一锅拿 ${fmt(params.base)}`
    : `涂满一锅拿 ${fmt(Math.max(1, Math.round(params.base * 0.3)))} 到 ${fmt(Math.round(params.base * 2))}，看涂满那一刻的金额`;
  const summary = [
    `${each}；每人 ${params.chances} 次机会，${params.cap == null ? "不限每人最多" : `每人最多 ${fmt(params.cap)}`}`,
    "游戏里分完或截止前 2 分钟停止，玩了没领的退回给你",
  ];
  const warnings = {};
  const pans = Math.floor(hb.total / params.base);
  if (pans < 10) warnings.base = `奖池只够涂大约 ${pans} 锅`;
  return { summary, hints: {}, warnings };
}

// 公钥。换钥匙要发新版本，旧钥匙留到用它开放的红包都结束
const PUBLIC_KEYS = {
  b1: { kty: "EC", crv: "P-256", x: "edSr5wIFx0RzfESHD-MUGwnXCT1eqliczONTnuWb_ts", y: "35kP4bHmdQE0nwbOWDmHJQDhx3096HuWYe3b4Q7NcN8" },
};
const VOUCHER = /^v1\.(\d{1,15})\.(\d{1,15})\.(\d{1,15})\.([a-z0-9]{1,8})\.([A-Za-z0-9_-]{86})$/;
const bytes = (text) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

/**
 * @param {Submission} submission
 * @param {import("./judge").Tools} tools
 * @returns {Promise<import("./judge").Verdict>}
 */
export async function judge(submission, tools) {
  const { input, user, hongbao: hb, params } = submission;
  const fmt = (v) => `${tools.money.format(v)} ${hb.unit ?? "LDC"}`;
  const parts = VOUCHER.exec(input);
  if (!parts) return { message: "请在涂黄油的网页里玩，玩完网页会替你领取" };
  const [, openedAt, id, amount, kid, signature] = parts;
  if (!Object.hasOwn(PUBLIC_KEYS, kid)) return { message: "这张凭证的钥匙已经停用，请回到网页重新领取" };
  if (Number(openedAt) !== hb.openedAt) return { message: "这张凭证不是这个红包的" };
  if (Number(id) !== user.id) return { message: "这张凭证不是你的" };
  const key = await crypto.subtle.importKey("jwk", PUBLIC_KEYS[kid], { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const signed = new TextEncoder().encode(input.slice(0, -signature.length - 1));
  const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, bytes(signature), signed);
  if (!valid) return { message: "凭证核对不上，请回到网页重新领取" };
  const wanted = Number(amount);
  if (params.cap != null && wanted > params.cap) return { message: "凭证上的金额超过了每人最多，没有记上" };
  const add = Math.min(wanted, hb.unclaimed);
  return {
    add,
    settle: true,
    message: add < wanted ? `领取 ${fmt(add)}（奖池只剩这么多）` : `领取 ${fmt(add)}`,
    announce: `涂黄油领走了 ${fmt(add)}`,
  };
}
