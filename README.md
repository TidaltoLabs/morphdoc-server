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

## 文档导航

- [开发规约](AGENTS.md)（`CLAUDE.md` 同源软链接）：能力边界、安全红线、版本号规则与门禁
- [路线图](ROADMAP.md)：里程碑与版本号唯一权威（含未来扩展路线 M04/M05）
- [变更记录](CHANGELOG.md)：对外可感知变更
- [架构规格](docs/architecture/A1-service-architecture.md) · [调研](docs/research/README.md) · [决策](docs/decisions/README.md) · [里程碑](docs/milestones/README.md) · [审查](docs/reviews/README.md)
