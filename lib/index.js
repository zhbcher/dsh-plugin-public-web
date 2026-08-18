/**
 * dsh-plugin-public-web — DSH WEB 公网插件
 *
 * 设计原则：绝不影响原版 DSH Web。
 *  - 本地访问（localhost/内网）：完全透传原版，无密码、工作区自由设置
 *  - 公网访问（经 cloudflared/代理）：启用用户名密码登录 + 后台配置工作区
 *
 * 实现方式（零侵入）：
 *  1. 不注册 prefix "/" 或任何会拦截原版请求的路由
 *  2. 只注册 DSH 原版不占用的 exact 路由：/login、/logout、/api/public.session-check
 *  3. tapIndex 注入守卫脚本：本地模式静默放行；公网模式未登录跳 /login，
 *     已登录后在前端覆写 fetch 拦截 /api/host.pickDirectory 返回配置路径
 *  4. workspaceRegistry.create 后台确保工作区存在（本地原版同样受益，但不强制）
 *
 * 配置（cordis patch config，或环境变量 PUBLIC_WEB_* 兜底）：
 *  - username / password          登录凭据
 *  - workspacePath                后台注册的工作区路径（公网模式必填）
 *  - workspaceTitle               工作区显示名（默认取目录名）
 *  - sessionDays                  会话有效期（默认 30 天）
 */
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, rmSync } from "node:fs";

const name = "public-web";
const inject = ["webServer", "workspaceRegistry"];

// ── IP 判断工具（区分本地/公网） ────────────────────────────────────────────
function ipToInt(ip) {
  if (!ip || ip.includes(":")) return null;
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  return parts.reduce((acc, oct) => (acc << 8) + parseInt(oct, 10), 0) >>> 0;
}

function isLocalIP(ip) {
  if (!ip) return false;
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (ip === "::1" || ip.startsWith("fe80:")) return true;
  if (ip.includes(":")) return false;
  const int = ipToInt(ip);
  if (int === null) return false;
  // 127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
  if (int >= 0x7f000000 && int <= 0x7fffffff) return true;
  if (int >= 0x0a000000 && int <= 0x0affffff) return true;
  if (int >= 0xac100000 && int <= 0xac1fffff) return true;
  if (int >= 0xc0a80000 && int <= 0xc0a8ffff) return true;
  return false;
}

function isLocalRequest(req) {
  // cloudflared 会设置 x-forwarded-for 为真实客户端公网 IP
  const forwarded = req.headers["x-forwarded-for"];
  if (forwarded) {
    const first = forwarded.split(",")[0].trim();
    return isLocalIP(first);
  }
  const realIP = req.headers["x-real-ip"];
  if (realIP) return isLocalIP(realIP.trim());
  // 无代理头：直连本机（本地访问）
  return true;
}

// ── 配置 ───────────────────────────────────────────────────────────────────
function resolveConfig(config = {}) {
  return {
    username: config.username ?? process.env.PUBLIC_WEB_USERNAME ?? "admin",
    password: config.password ?? process.env.PUBLIC_WEB_PASSWORD ?? "admin",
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

// ── 登录守卫脚本（注入 index.html 的 <head>）────────────────────────────────
// 关键：本地访问时守卫静默放行（原版零影响）；公网访问时检查登录态，
// 已登录则在浏览器端：
//  1) 覆写 fetch 拦截 pickDirectory → 返回后台配置的工作区路径
//  2) 过滤 workspace.list → 只展示后台配置的工作区（隐藏本地其它工作区）
//  3) 拦截所有 workspace.* 写操作（create/rename/delete/insertBefore 等）
//     → 返回"工作区由服务端配置，公网不可修改"（后端零改动，本地零影响）
function guardScript(cfg) {
  const wsPath = cfg.workspacePath || "";
  const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  return `<script>(function(){
  var __PW__ = { ws: '${esc(wsPath)}' };
  try {
    var x = new XMLHttpRequest();
    x.open('GET', '/api/public.session-check', false);
    x.send();
    if (x.status === 200) {
      var mode = 'local';
      try { mode = JSON.parse(x.responseText).mode || 'local'; } catch (e) {}
      if (mode === 'public' && __PW__.ws) {
        // 公网已登录：前端锁定工作区，全部由服务端配置
        var origFetch = window.fetch;
        var WRITE_METHODS = [
          'workspace.create', 'workspace.rename', 'workspace.delete',
          'workspace.insertBefore', 'workspace.insertSessionBefore',
          'workspace.archiveSession'
        ];
        function rpcIdFrom(init) {
          var rpcId = 'proxy-direct';
          try { rpcId = JSON.parse(init && init.body || '{}').rpcId || rpcId; } catch (e) {}
          return rpcId;
        }
        function jsonResponse(rpcId, obj) {
          return Promise.resolve(new Response(JSON.stringify({
            type: 'server-response', rpcId: rpcId, result: obj
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        window.fetch = function(input, init) {
          var url = typeof input === 'string' ? input : (input && input.url) || '';
          // 1) pickDirectory → 直接返回配置的工作区路径
          if (url.indexOf('/api/host.pickDirectory') !== -1) {
            return jsonResponse(rpcIdFrom(init), { ok: true, value: { path: __PW__.ws } });
          }
          // 2) workspace.list → 过滤，只保留配置的工作区
          if (url.indexOf('/api/workspace.list') !== -1) {
            var rpcId = rpcIdFrom(init);
            return origFetch.apply(this, arguments).then(function(resp) {
              return resp.json().then(function(data) {
                try {
                  var items = (data.result && data.result.value && data.result.value.items) || [];
                  var filtered = items.filter(function(w) {
                    return w && w.path === __PW__.ws;
                  });
                  data.result.value.items = filtered;
                  data.result.value.archivedSessionIds = [];
                } catch (e) {}
                return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
              }).catch(function() { return resp; });
            });
          }
          // 3) workspace.* 写操作 → 拒绝（服务端已配置工作区）
          for (var i = 0; i < WRITE_METHODS.length; i++) {
            if (url.indexOf('/api/' + WRITE_METHODS[i]) !== -1) {
              return jsonResponse(rpcIdFrom(init), {
                ok: false,
                error: { code: 'workspace-readonly', message: '工作区由服务端配置，公网访问不可添加或修改工作区' }
              });
            }
          }
          return origFetch.apply(this, arguments);
        };
      }
    } else {
      location.replace('/login');
    }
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

  // 1. 后台注册工作区（幂等：已存在则复用，不改变其 title；不影响本地原版）
  if (cfg.workspacePath) {
    ctx.workspaceRegistry.create(cfg.workspacePath, cfg.workspaceTitle || undefined)
      .then((ws) => ctx.logger.info(`public-web: 工作区就绪 → ${ws.path} (${ws.title})`))
      .catch((e) => ctx.logger.warn(`public-web: 工作区注册失败: ${e.message}`));
  } else {
    ctx.logger.warn("public-web: 未配置 workspacePath，公网登录后无法自动进入工作区");
  }

  // 2. 登录页 /login（exact 路由，DSH 原版不占用该路径）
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

  // 3. 登出 /logout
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

  // 4. 登录态检查 /api/public.session-check（守卫脚本同步 XHR 调用）
  //    - 本地访问（无公网代理头）：返回 { ok:true, mode:'local' }，守卫放行原版
  //    - 公网访问：已登录 → { ok:true, mode:'public' }；未登录 → 401
  ctx.webServer.register({
    kind: "exact",
    path: "/api/public.session-check",
    handler: (req, res) => {
      if (isLocalRequest(req)) {
        return json(res, 200, { ok: true, mode: "local" });
      }
      const cookies = parseCookies(req.headers.cookie ?? "");
      if (validSession(cookies[COOKIE_NAME])) {
        return json(res, 200, { ok: true, mode: "public" });
      }
      json(res, 401, { ok: false, login: "/login" });
    },
  });

  // 5. 登录守卫注入 index.html（本地访问时守卫静默放行，公网未登录跳 /login）
  ctx.webServer.tapIndex((htmlStr) => {
    const script = guardScript(cfg);
    if (htmlStr.includes("</head>")) return htmlStr.replace("</head>", script + "</head>");
    return script + htmlStr;
  });

  ctx.logger.info(`public-web: 已启用（本地访问保持原版；公网访问需登录，工作区 ${cfg.workspacePath || "(未配置)"}）`);
}

export { apply, inject, name };