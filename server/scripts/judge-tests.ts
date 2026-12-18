// 本机：把开发钥匙（secrets/voucher.jwk，没有就生成）的公钥写进 judge/judge.js，
// 用它签好 judge/tests.json 和 simulate.json 里的凭证。服务启动时会换成服务器那把钥匙重签（judge-bundle.ts）。
// 运行：bun server/scripts/judge-tests.ts
import { loadOrCreateKey, publicOf, Signer } from "../src/voucher";

const root = new URL("../../", import.meta.url).pathname;
const jwk = await loadOrCreateKey(`${root}secrets/voucher.jwk`);
const signer = new Signer(jwk);
const pub = publicOf(jwk);

const jsFile = `${root}judge/judge.js`;
const src = await Bun.file(jsFile).text();
await Bun.write(jsFile, src.replace(/const PUBLIC_KEYS = \{[\s\S]*?\n\};/, `const PUBLIC_KEYS = {\n  ${signer.kid}: { kty: "EC", crv: "P-256", x: "${pub.x}", y: "${pub.y}" },\n};`));

// 测试里的开放时间：开发包默认的（提交时间 2026-10-24 12:00 北京时间的前一小时）
const OPENED = Date.parse("2026-10-24T03:00:00Z");
const me = 10000;
const v = (amount: number, o: { id?: number; openedAt?: number } = {}) => signer.sign({ openedAt: o.openedAt ?? OPENED, id: o.id ?? me, amount });
const good = await v(135);
const tampered = good.replace(".135.", ".935.");
const unknownKid = good.replace(`.${signer.kid}.`, ".zz9.");

const tests = {
  $schema: "./tests.schema.json",
  tests: [
    { name: "凭证对得上：领取 1.35", input: good, expect: { add: 135, settle: true, settled: 135, message: "领取 1.35 LDC" } },
    { name: "正好每人最多", params: { cap: 135 }, input: good, expect: { add: 135, settle: true } },
    { name: "超过每人最多：不记", params: { cap: 100 }, input: good, expect: { add: 0, settled: null, message: "凭证上的金额超过了每人最多，没有记上" } },
    {
      name: "奖池只剩一点：领剩下的",
      hongbao: { total: 200 },
      claims: [{ user: { id: 20001, username: "小明" }, amount: 150, input: "v1.占位", at: "2026-10-24T11:30:00+08:00" }],
      input: good,
      expect: { add: 50, settle: true, message: "领取 0.50 LDC（奖池只剩这么多）" },
    },
    { name: "别人的凭证", input: await v(135, { id: 10001 }), expect: { add: 0, settled: null, message: "这张凭证不是你的" } },
    { name: "别的红包的凭证", input: await v(135, { openedAt: OPENED - 3_600_000 }), expect: { add: 0, settled: null, message: "这张凭证不是这个红包的" } },
    { name: "改过金额：签名对不上", input: tampered, expect: { add: 0, settled: null, message: "凭证核对不上，请回到网页重新领取" } },
    { name: "不认识的钥匙", input: unknownKid, expect: { add: 0, settled: null, message: "这张凭证的钥匙已经停用，请回到网页重新领取" } },
    {
      name: "三方积分红包：按最小单位领",
      hongbao: { total: 5000, points: { name: "星星", unit: "星星", step: "1" } },
      input: good,
      expect: { add: 135, settle: true, settled: 135, message: "领取 135 星星" },
    },
    { name: "不是凭证（手打）", input: "我涂满了", expect: { add: 0, settled: null, message: "请在涂黄油的网页里玩，玩完网页会替你领取" } },
  ],
};
await Bun.write(`${root}judge/tests.json`, `${JSON.stringify(tests, null, 2)}\n`);

const simulate = {
  $schema: "./simulate.schema.json",
  hongbao: { title: "涂黄油", total: 2000 },
  submissions: [
    { who: "小李", input: await v(135, { id: 10001 }) },
    { who: "小明", input: "我涂满了" },
  ],
  params: { base: 50, chances: 2, dynamic: true, difficulty: "easy", order: "random" },
};
await Bun.write(`${root}judge/simulate.json`, `${JSON.stringify(simulate, null, 2)}\n`);
console.log(`写好了：judge.js 的公钥（${signer.kid}）、tests.json ${tests.tests.length} 条、simulate.json`);
