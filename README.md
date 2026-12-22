# IP // WORKER

纯基于 **Cloudflare Worker** 原生数据（`request.cf` + 安全请求头）构建的极简 IP 数据查询单页网站。

- **零外部 API**：不请求任何第三方 IP 数据库，无 KV / D1 / R2 依赖，纯边缘实时响应。
- **无圆角 · 深色 · 极简风格**：全局 `border-radius: 0`、深黑单色系（`#080808` / `#0e0e0e`）、1px 细线网格、等宽字体排版。
- **自动识别 `curl` 返回 JSON**：`curl` / `wget` / `httpie` 等 CLI 客户端直接请求 `/` 或携带 `Accept: application/json` 会自动返回格式化 JSON。
- **单页双视图**：浏览器访问支持 `OVERVIEW`（位置 / 网络 / 客户端信息 + CLI 命令复制）与 `JSON`（`STRUCTURED` / `RAW CF` 切换、复制与下载）。
- **零安全泄露**：`/raw` 仅输出安全白名单请求头（不会暴露 `Cookie`、`Authorization` 等敏感头），HTML 严格转义防范 XSS。

## 接口说明

| 路径 / 参数 | 响应格式 | 说明 |
| --- | --- | --- |
| `GET /`（浏览器） | `text/html` | 极简深色无圆角单页 UI |
| `GET /`（`curl` 等 CLI 或 `Accept: application/json`） | `application/json` | 自动返回结构化 JSON |
| `GET /json`（或 `/api`、`/api/ip`） | `application/json` | 始终返回结构化 JSON |
| `GET /ip`（或 `/text`） | `text/plain` | 仅返回纯文本 IP |
| `GET /raw` | `application/json` | 返回完整 `request.cf` 与安全请求头 |
| `GET /health` | `application/json` | 健康检查 |
| `?pretty=0` / `?format=json\|text\|raw\|html` | - | 控制输出压缩或强制指定格式 |

## `curl` 示例

```bash
curl https://your-worker.workers.dev
curl https://your-worker.workers.dev/json
curl -H "Accept: application/json" https://your-worker.workers.dev
curl https://your-worker.workers.dev/ip
curl https://your-worker.workers.dev/raw
```

## 本地测试与部署

```bash
# 运行内置单元测试（Node.js >= 18，无需安装依赖）
npm test

# 使用 Wrangler 本地调试或部署
npx wrangler dev
npx wrangler deploy
```
