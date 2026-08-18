#!/bin/bash
# DSH Web 启动/重启脚本（自动带公网域名信任）
#
# 用法（以后重启 DSH web 只需这一条命令）:
#   bash ~/deepseek/dsh-plugin-public-web/start-dsh.sh
#
# 功能:
#   - 若 3080 已有 DSH web 在跑，自动优雅停止旧进程，再启动新的
#   - 自动附带 --trusted-host <域名>（DSH rc.7 起 trustedHosts 默认为空，
#     公网 /api 请求会被 browser-trust fence 403，必须显式信任公网域名）
#   - 前台运行（Ctrl+C 停止），日志实时可见

DSH_WEB_DOMAIN="dsh.q-fan.cn"
DSH_BIN="/Users/zhoubo/.npm/_npx/1e7f6d9597241db0/node_modules/.bin/dsh"
PORT=3080

echo "════════════════════════════════════════════"
echo "  DSH Web 启动脚本（信任公网域名: ${DSH_WEB_DOMAIN}）"
echo "════════════════════════════════════════════"

# 1. 停止旧进程（若存在）
OLD=$(lsof -tiTCP:${PORT} -sTCP:LISTEN 2>/dev/null)
if [ -n "$OLD" ]; then
  echo ""
  echo "[1/2] 发现 3080 已有进程 (PID $OLD)，停止旧 DSH web..."
  kill -TERM $OLD 2>/dev/null
  sleep 2
  STILL=$(lsof -tiTCP:${PORT} -sTCP:LISTEN 2>/dev/null)
  if [ -n "$STILL" ]; then
    kill -9 $STILL 2>/dev/null
    sleep 1
  fi
  echo "      ✅ 已停止"
else
  echo ""
  echo "[1/2] 3080 空闲，无需停止"
fi

# 2. 启动新进程（前台，带 --trusted-host）
echo ""
echo "[2/2] 启动 DSH Web..."
echo "      域名信任: ${DSH_WEB_DOMAIN}"
echo "      端口:     ${PORT}"
echo "      (Ctrl+C 停止)"
echo ""
cd /Users/zhoubo
exec "$DSH_BIN" web --trusted-host "$DSH_WEB_DOMAIN"
