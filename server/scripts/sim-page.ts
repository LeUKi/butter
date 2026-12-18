// 本机联调：把网页打包进 judge/page/，给开发包的模拟器（npm run page）用。
// 模拟器的网页在 http://localhost:8731，服务另开在 8806（红包站设成模拟器）：
//   SITE=http://127.0.0.1:8730 PAGE=http://localhost:8731 JUDGE_ID=test SIM_CLOCK=2026-10-24T04:00:00Z PORT=8806 bun run server/src/server.ts
// 网页里连哪个服务、SDK 从哪来，写进 window.BUTTER。
const root = new URL("../../", import.meta.url).pathname;
const out = `${root}judge/page`;
const svc = process.env.SVC || "ws://127.0.0.1:8806/ws";
const site = process.env.SIM || "http://127.0.0.1:8730";
const bot = process.env.BOT === "1"; // BOT=1：网页里脚本替人玩（只在模拟器里试流程用）
const r = await Bun.build({ entrypoints: [`${root}web/index.html`], outdir: out, minify: true, define: { "process.env.NODE_ENV": '"development"' } });
if (!r.success) { console.error(r.logs); process.exit(1); }
const file = `${out}/index.html`;
const html = await Bun.file(file).text();
await Bun.write(file, html.replace("<head>", `<head><script>window.BUTTER=${JSON.stringify({ svc, site, bot })}</script>`));
console.log(`打包好了：${out}（服务 ${svc}，SDK ${site}）`);
