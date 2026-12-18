#!/usr/bin/env bash
# 打源码包（几十 KB），传到服务器上构建：
#   本机：./deploy-pack.sh  →  deploy/butter-src-<时间>.tgz
#   服务器：cd <目录> && tar xzf butter-src-<时间>.tgz && docker compose up -d --build
# 有 deploy/compose.yml（自己服务器用的，不进仓库）就打它，没有就打仓库里的 compose.yml。
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p deploy
COMPOSE_DIR=.
[ -f deploy/compose.yml ] && COMPOSE_DIR=deploy
OUT=deploy/butter-src-$(date +%Y%m%d-%H%M).tgz
COPYFILE_DISABLE=1 tar --no-mac-metadata -czf "$OUT" Dockerfile .dockerignore package.json tsconfig.json core server/src web judge/judge.js judge/tests.json -C "$COMPOSE_DIR" compose.yml
echo "compose.yml 用的是 $COMPOSE_DIR/compose.yml"
ls -l "$OUT"
md5 -q "$OUT" 2>/dev/null || md5sum "$OUT"
