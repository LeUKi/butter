# 涂黄油服务：Bun（HTTP + WebSocket + SQLite），网页由 Bun 在启动时打包（NODE_ENV=production）。
# 构建：docker build -t butter .   运行：见 compose.yml
# 基础层按摘要钉住，x86_64 和 arm64 都能构建。

FROM oven/bun:1.3.13-debian@sha256:e95356cb8e1de62ad69ab3bd3584ba947013d27650a226804d2fc0af4e17dac2
WORKDIR /app
COPY package.json tsconfig.json ./
COPY core ./core
COPY server/src ./server/src
COPY web ./web
# 判定器（服务启动时换上自己的公钥、重签测试凭证，发布时从 <网页>/judge/ 取）
COPY judge/judge.js judge/tests.json ./judge/
# 每只锅的参考用时构建时算好（启动时不用再算十几秒）
ENV REFS=/app/refs.json
RUN bun -e 'const m = await import("./server/src/shapes.ts"); for (const s of m.SHAPES) m.refSteps(s.id);' && test -s /app/refs.json
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8795 \
    DB=/data/butter.sqlite \
    JUDGE_SRC=/app/judge
VOLUME /data
EXPOSE 8795
HEALTHCHECK --interval=30s --timeout=3s CMD bun -e "fetch('http://127.0.0.1:8795/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bun", "run", "server/src/server.ts"]
