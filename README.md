# dsh-plugin-public-web

**DeepSeek Harness Web 公网插件**：为 DSH 提供安全的公网访问入口。

- 🔐 **用户名密码登录**：访问 `/login` 显示登录页，验证通过后进入 DSH Web
- 📂 **后台配置工作区**：插件启动时用配置参数自动注册工作区，登录后系统自带该工作区，无需在 Web 页面选择
- 🚫 **不修改原版代码**：不 patch 任何 `@deepseek-ai/*` 源文件，DSH 升级零影响
- 🔌 **即插即用**：独立 npm 包 + `cordis.patch.yml` 挂载（与 [dsh-plugin-lark](https://github.com/zhbcher/dsh-plugin-lark) 同构）

## 功能

| 能力 | 说明 |
| --- | --- |
| 登录页 | `GET /login` 返回登录表单，`POST /login` 校验用户名/密码并设置会话 Cookie |
| 登录守卫 | 向 index.html 注入守卫脚本，未登录访问任意页面自动跳转 `/login` |
| 后台工作区 | 启动时调用 `workspaceRegistry.create(workspacePath)` 自动注册配置的工作区 |
| pickDirectory 拦截 | 前端调用 `/api/host.pickDirectory` 时直接返回配置的工作区路径，不再弹服务端原生文件夹选择器（远程用户无法操作系统对话框） |
| 会话持久化 | 会话 token 持久化在 `~/.dsh/public-web-sessions.json`（0600 权限），重启 DSH 不失效 |
| 登出 | `POST /logout` 清除会话 |

## 安装

### 1. 创建插件目录

将本仓库克隆或放置到任意位置，例如 `~/deepseek/dsh-plugin-public-web/`。

### 2. 挂载到 DSH Web profile

在 `~/.dsh/profiles/web/node_modules/` 下建立符号链接：

```bash
ln -sfn /path/to/dsh-plugin-public-web ~/.dsh/profiles/web/node_modules/dsh-plugin-public-web
```

在 `~/.dsh/profiles/web/cordis.patch.yml` 追加：

```yaml
# 公网 DSH WEB 插件
- insert:
    - id: public-web
      name: 'dsh-plugin-public-web'
      config:
        username: 'admin'
        password: 'CHANGE_ME'
        workspacePath: '/path/to/your/workspace'
        workspaceTitle: 'my-workspace'
        sessionDays: 30
```

DSH Web 对 `cordis.patch.yml` 启用了 HMR（热重载），修改后**无需重启**即可生效；若你的部署未启用 HMR，重启 `dsh web` 即可。

### 3. 公网暴露（可选）

若需公网访问，配置反向代理 / Cloudflare Tunnel 将域名指向 DSH Web 端口（默认 `127.0.0.1:3080`）。

## 配置

| 配置项 | 环境变量兜底 | 默认 | 说明 |
| --- | --- | --- | --- |
| `username` | `PUBLIC_WEB_USERNAME` | `admin` | 登录用户名 |
| `password` | `PUBLIC_WEB_PASSWORD` | `admin` | 登录密码（**务必修改**） |
| `workspacePath` | `PUBLIC_WEB_WORKSPACE` | （必填） | 后台注册的工作区路径 |
| `workspaceTitle` | `PUBLIC_WEB_WORKSPACE_TITLE` | 目录名 | 工作区显示名 |
| `sessionDays` | `PUBLIC_WEB_SESSION_DAYS` | `30` | 会话有效期（天） |

## 使用

- 登录：`https://<your-domain>/login`
- 登出：`POST /logout`
- 登录后自动进入配置的工作区

## 安全说明

- 会话 Cookie：`HttpOnly` + `SameSite=Strict` + `Secure`
- 登录守卫使用**同步 XHR** 检查登录态（HttpOnly Cookie 前端 JS 读不到，必须走服务端校验）
- `pickDirectory` 端点无有效会话返回 `401`
- **API 层**：插件在页面层鉴权；若需对 `/api/*` 二次强制鉴权，建议配合 Cloudflare Access（Zero Trust）或仅将 DSH 绑定在本机回环地址

## 工作原理

```
浏览器 ──> /login（插件注册的 exact 路由）
              │  提交用户名/密码
              ▼
          校验通过 → Set-Cookie → 跳转 /
                              │
                              ▼
              index.html + 守卫脚本（tapIndex 注入）
                 │  同步 XHR 检查会话
                 ▼
              通过 → DSH Web 正常加载
```

- `webServer.register`：注册 `/login`、`/logout`、`/api/public.session-check`、`/api/host.pickDirectory` 四个 exact 路由
- `webServer.tapIndex`：向 index.html `<head>` 注入守卫脚本
- `workspaceRegistry.create`：后台注册工作区

## License

MIT
