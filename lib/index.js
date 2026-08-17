/**
 * dsh-plugin-public-web — DSH WEB 公网插件
 *
 * 职责（刻意不修改原版 DSH WEB 任何代码）：
 *  1. 提供 /login 用户名密码登录页（GET 表单 + POST 校验）
 *  2. 向 DSH index.html 注入登录守卫（未登录跳 /login）
 *  3. 启动时用参数（config）在后台注册工作区（workspaceRegistry.create）
 *  4. 拦截 /api/host.pickDirectory：直接返回配置的工作区路径，
 *     不再弹服务端原生文件夹选择器（远程用户无法操作）
 *
 * 配置（cordis patch config，或环境变量 PUBLIC_WEB_* 兜底）：
 *  - username / password          登录凭据
 *  - workspacePath                后台注册的工作区路径
 *  - workspaceTitle               工作区显示名（默认取目录名）
 *  - sessionDays                  会话有效期（默认 30 天）
 */
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, rmSync } from "node:fs";

const name = "public-web";
const inject = ["webServer", "workspaceRegistry"];

// ── 配置 ───────────────────────────────────────────────────────────────────
function resolveConfig(config = {}) {
  return {
    username: config.username ?? process.env.PUBLIC_WEB_USERNAME ?? "admin",
    password: config.password ?? process.env.PUBLIC_WEB_PASSWORD ?? "admin",
    // 工作区路径必须显式配置（cordis config 或环境变量），代码不含本机默认值
    workspacePath: config.workspacePath ?? process.env.PUBLIC_WEB_WORKSPACE ?? "",
    workspaceTitle: config.workspaceTitle ?? process.env.PUBLIC_WEB_WORKSPACE_TITLE ?? "",
    sessionDays: Number(config.sessionDays ?? process.env.PUBLIC_WEB_SESSION_DAYS ?? 30),
  };
}

const HOME = homedir();
const SESSIONS_FILE = join(HOME, ".dsh", "public-web-sessions.json");
const COOKIE_NAME = "dsh_public_session";

// ── Session 存储（文件持久化，重启不失效）─────────────────────────────────
function loadSessions() {
  try {
    if (!existsSync(SESSIONS_FILE)) return {};
    return JSON.parse(readFileSync(SESSIONS_FILE, "utf8"));
  } catch {
    return {};
  }
}

function saveSessions(sessions) {
  try {
    mkdirSync(join(HOME, ".dsh"), { recursive: true });
    writeFileSync(SESSIONS_FILE, JSON.stringify(sessions, null, 2), "utf8");
    chmodSync(SESSIONS_FILE, 0o600);
  } catch { /* 持久化失败不影响主流程 */ }
}

function createSession(username, days) {
  const sessions = loadSessions();
  const token = randomBytes(32).toString("hex");
  const expiresAt = Date.now() + days * 24 * 3600 * 1000;
  sessions[token] = { username, expiresAt };
  saveSessions(sessions);
  return token;
}

function validSession(token) {
  if (!token) return false;
  const sessions = loadSessions();
  const s = sessions[token];
  if (!s) return false;
  if (s.expiresAt < Date.now()) {
    delete sessions[token];
    saveSessions(sessions);
    return false;
  }
  return true;
}

function destroySession(token) {
  if (!token) return;
  const sessions = loadSessions();
  if (sessions[token]) {
    delete sessions[token];
    saveSessions(sessions);
  }
}

// ── 登录页 HTML ────────────────────────────────────────────────────────────
function loginPage(cfg, error) {
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DSH Web 登录</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: #0f172a; color: #e2e8f0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; min-height: 100vh; display: flex; align-items: center; justify-content: center; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 40px 36px; width: 380px; box-shadow: 0 25px 60px -12px rgba(0,0,0,.6); }
  .logo { width: 48px; height: 48px; border-radius: 12px; background: linear-gradient(135deg, #3b82f6, #8b5cf6); display: flex; align-items: center; justify-content: center; font-size: 24px; margin: 0 auto 16px; }
  h1 { text-align: center; font-size: 20px; color: #f1f5f9; margin-bottom: 6px; }
  .sub { text-align: center; color: #94a3b8; font-size: 13px; margin-bottom: 28px; }
  label { display: block; font-size: 13px; color: #94a3b8; margin: 14px 0 6px; }
  input { width: 100%; padding: 11px 14px; border-radius: 10px; border: 1px solid #475569; background: #0f172a; color: #f1f5f9; font-size: 15px; outline: none; }
  input:focus { border-color: #3b82f6; box-shadow: 0 0 0 3px rgba(59,130,246,.2); }
  button { width: 100%; margin-top: 24px; padding: 12px; border: none; border-radius: 10px; background: linear-gradient(135deg, #3b82f6, #6366f1); color: #fff; font-size: 15px; font-weight: 600; cursor: pointer; }
  button:hover { filter: brightness(1.1); }
  .err { background: rgba(239,68,68,.12); border: 1px solid rgba(239,68,68,.35); color: #fca5a5; padding: 10px 12px; border-radius: 10px; font-size: 13px; margin-top: 18px; text-align: center; }
  .foot { text-align: center; color: #64748b; font-size: 12px; margin-top: 22px; }
</style></head><body>
<div class="card">
  <div class="logo">🔐</div>
  <h1>DSH Web</h1>
  <p class="sub">DeepSeek Harness 公网入口</p>
  <form method="POST" action="/login">
    <label for="username">用户名</label>
    <input type="text" id="username" name="username" autocomplete="username" autofocus required>
    <label for="password">密码</label>
    <input type="password" id="password" name="password" autocomplete="current-password" required>
    <button type="submit">登 录</button>
    ${error ? '<div class="err">用户名或密码错误</div>' : ''}
  </form>
  <div class="foot">登录后自动进入配置的工作区</div>
</div></body></html>`;
}

// ── 登录守卫（注入 index.html 的 <head>）──────────────────────────────────
// 注意：session cookie 是 HttpOnly，document.cookie 读不到。
// 必须用同步 XHR 调 /api/public.session-check 判定登录态，
// 保证在 DSH 的 module script 执行前完成检查。
function guardScript() {
  return `<script>(function(){
  try {
    var x = new XMLHttpRequest();
    x.open('GET', '/api/public.session-check', false);
    x.send();
    if (x.status !== 200) { location.replace('/login'); }
  } catch (e) { location.replace('/login'); }
})();</script>`;
}

// ── 工具 ───────────────────────────────────────────────────────────────────
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const raw of header.split(";")) {
    const idx = raw.indexOf("=");
    if (idx > -1) out[raw.slice(0, idx).trim()] = raw.slice(idx + 1).trim();
  }
  return out;
}

function json(res, code, obj) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
}

function html(res, code, body) {
  res.writeHead(code, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}

// ── 插件主体 ──────────────────────────────────────────────────────────────
function apply(ctx, config) {
  const cfg = resolveConfig(config);

  // 1. 后台注册工作区（幂等：已存在则复用，不改变其 title）
  if (cfg.workspacePath) {
    ctx.workspaceRegistry.create(cfg.workspacePath, cfg.workspaceTitle || undefined)
      .then((ws) => ctx.logger.info(`public-web: 工作区就绪 → ${ws.path} (${ws.title})`))
      .catch((e) => ctx.logger.warn(`public-web: 工作区注册失败: ${e.message}`));
  } else {
    ctx.logger.warn("public-web: 未配置 workspacePath，跳过工作区注册（请配置 PUBLIC_WEB_WORKSPACE 或 cordis config）");
  }

  // 2. /login 登录页（GET 表单 + POST 校验）
  ctx.webServer.register({
    kind: "exact",
    path: "/login",
    handler: async (req, res) => {
      const method = req.method ?? "GET";
      if (method === "GET") {
        return html(res, 200, loginPage(cfg, false));
      }
      if (method === "POST") {
        const body = await readBody(req);
        const params = new URLSearchParams(body);
        const username = params.get("username") ?? "";
        const password = params.get("password") ?? "";
        if (username === cfg.username && password === cfg.password) {
          const token = createSession(username, cfg.sessionDays);
          res.writeHead(302, {
            location: "/",
            "set-cookie": `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=${cfg.sessionDays * 86400}`,
          });
          return res.end();
        }
        return html(res, 200, loginPage(cfg, true));
      }
      res.writeHead(405); res.end();
    },
  });

  // 3. 登出
  ctx.webServer.register({
    kind: "exact",
    path: "/logout",
    handler: (req, res) => {
      const cookies = parseCookies(req.headers.cookie ?? "");
      destroySession(cookies[COOKIE_NAME]);
      res.writeHead(302, {
        location: "/login",
        "set-cookie": `${COOKIE_NAME}=; Path=/; Max-Age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT`,
      });
      res.end();
    },
  });

  // 4. 登录态检查（index.html 守卫脚本同步 XHR 调用；HttpOnly cookie 前端读不到）
  //    注意：DSH 走 cloudflared 公网 HTTPS，Secure cookie 可正常下发；
  //    若纯本地 http 访问则 curl 需 --insecure 且不带 cookie 时守卫会跳登录。
  ctx.webServer.register({
    kind: "exact",
    path: "/api/public.session-check",
    handler: (req, res) => {
      const cookies = parseCookies(req.headers.cookie ?? "");
      if (validSession(cookies[COOKIE_NAME])) {
        return json(res, 200, { ok: true });
      }
      json(res, 401, { ok: false, login: "/login" });
    },
  });

  // 4. 登录守卫注入 index.html
  ctx.webServer.tapIndex((htmlStr) => {
    const script = guardScript();
    if (htmlStr.includes("</head>")) return htmlStr.replace("</head>", script + "</head>");
    return script + htmlStr;
  });

  // 5. 拦截 pickDirectory：返回配置的工作区路径（前端不会再触发服务端原生对话框）
  ctx.webServer.register({
    kind: "exact",
    path: "/api/host.pickDirectory",
    handler: async (req, res) => {
      // 登录守卫（防止绕过页面直接调用）
      const cookies = parseCookies(req.headers.cookie ?? "");
      if (!validSession(cookies[COOKIE_NAME])) {
        return json(res, 401, { error: "unauthorized", login: "/login" });
      }
      const body = await readBody(req);
      let rpcId = "proxy-direct";
      try {
        const parsed = JSON.parse(body);
        if (parsed && typeof parsed.rpcId === "string") rpcId = parsed.rpcId;
      } catch {}
      json(res, 200, {
        type: "server-response",
        rpcId,
        result: { ok: true, value: { path: cfg.workspacePath } },
      });
    },
  });

  ctx.logger.info(`public-web: 登录页 /login 已注册（用户 ${cfg.username}，工作区 ${cfg.workspacePath}）`);
}

export { apply, inject, name };
