# morphdoc-server

无业务状态通用同源分页 Markdown 渲染与异步 PDF 导出无头服务（Headless Rendering Service for MorphDoc & TidaltoLabs Ecosystem）。

## 核心特性

- **单容器自包含**：内置浏览器分页渲染包，通过仅限本机回环的 `/renderer/*` 挂载，无须依赖外部 Web 前端服务。
- **全量继承 MorphDoc 排版能力**：支持 `ExportConfig v4`、4 类语义文档画像（公文/简报/项目报告/标书）、15 套内置主题 + `LOCAL_THEMES_DIR` 扩展、KaTeX 公式、代码高亮、脚注、任务列表、GitHub Alerts、ECharts 与 Mermaid（ELK/Dagre）。
- **同步 + 异步双交付模式**：
  - 同步直出：`POST /api/v1/render/pdf`、`POST /api/v1/render/preview-html`；
  - 异步任务：`POST /api/v1/jobs`、`GET /api/v1/jobs/:jobId`、SSE `GET /api/v1/jobs/:jobId/events`、`GET /api/v1/jobs/:jobId/artifact`、`DELETE /api/v1/jobs/:jobId`。
- **零依赖默认兜底 + 可插拔端口**：默认内置内存任务存储 + 隔离临时目录（TTL 自动清理/可选阅后即焚），零外部中间件即可启动；同时固化 `JobStore`、`ArtifactStore`、`JobEventBus`、`OutputFormatHandler` 标准扩展端口。
- **纵深安全边界**：Chromium 进程全断网（DNS 阻断 + 全路由/WebSocket 拦截 + 严格 CSP）、类 vLLM 轻量 API Key 鉴权（默认关闭供内网直连，公网可配）、远程图片按需开启并支持 `*` 与 URL 前缀白名单 + 私网 IP/DNS 重绑定防护。

## 快速开始

```bash
pnpm install
pnpm run build
pnpm run start
```

或使用 Docker Compose 零依赖启动：

```bash
docker compose -f deploy/compose.yaml up --build
```

## HTTP / SSE 接口概览

| 路由 | 方法 | 说明 |
| --- | --- | --- |
| `/health` · `/health/live` · `/health/ready` | `GET` | 存活、就绪与服务状态探针 |
| `/api/v1/capabilities` | `GET` | 返回支持格式、纸张规格、默认 `ExportConfig v4` 与极限配额 |
| `/api/v1/themes` · `/api/v1/themes/:themeId` | `GET` | 列出 15 套官方主题与本地扩展主题 |
| `/api/v1/render/pdf` | `POST` | 同步渲染 PDF 二进制（支持 `exportConfig` 与快捷字段 `theme`/`paperSize`/`orientation`/`margins` 等） |
| `/api/v1/render/preview-html` | `POST` | 同步返回独立带 CSP 的分页预览 HTML |
| `/api/v1/jobs` | `POST` | 提交异步渲染任务（`202` + `jobId`） |
| `/api/v1/jobs/:jobId` | `GET` | 查询任务状态、当前 `stage`、进度百分比与诊断信息 |
| `/api/v1/jobs/:jobId/events` | `GET` | SSE 实时阶段流（`queued` -> `parsing` -> `resolving_assets` -> `rendering_media` -> `paginating` -> `printing` -> `saving_artifact` -> `completed`） |
| `/api/v1/jobs/:jobId/artifact` | `GET` | 下载 finished 产物（支持 `?consume=true` 阅后即焚） |
| `/api/v1/jobs/:jobId` | `DELETE` | 取消排队/运行中任务或提前清理产物 |

## 常用环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` / `PORT` | `127.0.0.1` / `3000` | 监听地址与端口（容器部署设 `HOST=0.0.0.0`） |
| `API_KEY` / `API_KEYS` | 空 | 轻量鉴权密钥（支持逗号分隔或 JSON 数组） |
| `AUTH_EXEMPT_HEALTH` | `true` | 是否豁免 `/health*` 探针鉴权 |
| `CORS_ORIGINS` | 空 | 允许的 CORS 源（`*` 或逗号分隔） |
| `PDF_CONCURRENCY` / `PDF_MAX_QUEUE` | `2` / `6` | Chromium 并发渲染槽位数与排队上限 |
| `PDF_TIMEOUT_MS` / `MAX_MARKDOWN_BYTES` | `120000` / `2097152` | 单次渲染超时与 Markdown 体积上限 |
| `LOCAL_THEMES_DIR` | 空 | 外部自定义主题根目录 |
| `REMOTE_IMAGE_ENABLED` | `false` | 是否允许服务端预拉取远程图片 |
| `REMOTE_IMAGE_ALLOWLIST` | `[]` | 远程图片白名单（`*` 或 URL 前缀数组/逗号分隔） |
| `REMOTE_IMAGE_ALLOW_PRIVATE_IP` | `false` | 是否允许抓取私网/内网图片地址 |
| `JOB_STORE_DRIVER` / `ARTIFACT_STORE_DRIVER` | `memory` / `local-temp` | 任务与产物存储驱动 |
| `JOB_TTL_MS` / `JOB_MAX_RECORDS` | `900000` / `200` | 异步任务过期时长与内存最大保留条数 |

## 文档导航

- [开发规约](AGENTS.md)（`CLAUDE.md` 同源软链接）：能力边界、安全红线、版本号规则与门禁
- [路线图](ROADMAP.md)：里程碑与版本号唯一权威（含未来扩展路线 M04/M05）
- [变更记录](CHANGELOG.md)：对外可感知变更
- [架构规格](docs/architecture/A1-service-architecture.md) · [调研](docs/research/README.md) · [决策](docs/decisions/README.md) · [里程碑](docs/milestones/README.md) · [审查](docs/reviews/README.md)
