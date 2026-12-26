---
title: A1 · morphdoc-server 架构规格与接口契约
type: architecture
status: active
updated: 2026-12-19
---

# A1 · morphdoc-server 架构规格与接口契约

## 一、系统分层架构

```mermaid
flowchart TB
    HTTP["HTTP / SSE 接入层（Fastify + 类 vLLM API Key 鉴权）"]
    SYNC["同步渲染接口<br/>/api/v1/render/{pdf,preview-html}"]
    JOBS["异步任务接口<br/>/api/v1/jobs (+ /events, /artifact)"]
    COORD["AsyncJobCoordinator + OutputFormatRegistry"]
    PIPE["文档准备层<br/>normalizeExportConfig + renderMarkdown + ImageResolver + ThemeRegistry"]
    GATE["ConcurrencyGate + BrowserPool (SSRFGuard + 回环 /renderer/*)"]
    PORTS["标准端口: JobStore · ArtifactStore · JobEventBus<br/>(默认: Memory / LocalTemp / InMemoryBus)"]

    HTTP --> SYNC & JOBS
    SYNC --> COORD
    JOBS --> COORD
    COORD --> PORTS
    COORD --> PIPE --> GATE
```

## 二、HTTP 接口契约

| 路由 | 方法 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `/health` · `/health/live` · `/health/ready` | `GET` | 可豁免 | 进程存活与浏览器就绪探针 |
| `/api/v1/capabilities` | `GET` | 遵循开关 | 返回版本、支持格式、纸张规格、默认 `ExportConfig v4` 与极限配额 |
| `/api/v1/themes` · `/api/v1/themes/:themeId` | `GET` | 遵循开关 | 列出全部 15 套内置主题与外挂本地主题 |
| `/api/v1/render/pdf` | `POST` | 遵循开关 | 同步渲染 PDF 二进制流（带 `X-Page-Count` / `Server-Timing` 响应头） |
| `/api/v1/render/preview-html` | `POST` | 遵循开关 | 同步返回独立分页预览 HTML 与诊断结果 |
| `/api/v1/jobs` | `POST` | 遵循开关 | 提交异步渲染任务（`202 Accepted` + `jobId`） |
| `/api/v1/jobs/:jobId` | `GET` | 遵循开关 | 查询任务状态、当前 `stage`、进度百分比与诊断 |
| `/api/v1/jobs/:jobId/events` | `GET` | 遵循开关 | SSE 实时阶段流（补发历史快照，终态自动结束） |
| `/api/v1/jobs/:jobId/artifact` | `GET` | 遵循开关 | 下载成品（支持 `?consume=true` 阅后即焚） |
| `/api/v1/jobs/:jobId` | `DELETE` | 遵循开关 | 取消排队/运行中任务或清理产物 |
| `/renderer/*` | `GET` | 仅回环 | 向无头 Chromium 提供打包渲染器、KaTeX 与主题字体资源 |

## 三、核心架构约束（C01–C14）

| 编号 | 约束内容 | 验证方式 |
| --- | --- | --- |
| C01 | `/renderer/*` 仅响应 `127.0.0.1` / `::1` / `::ffff:127.0.0.1`，外部访问返回 `403` | `security-and-api.test.ts` |
| C02 | Chromium 强制 `--host-resolver-rules` 断网、拦截全量非白名单 HTTP 与 WebSocket、严格 CSP | `ssrf-guard.test.ts` + E2E |
| C03 | 完整兼容 `ExportConfig v4` 与快捷平铺参数，统一经 `normalizeExportConfig` 合并校验 | `config.test.ts` + E2E |
| C04 | 内置 15 套 `@tidaltolabs/markdown-themes` 主题全加载；外挂 `LOCAL_THEMES_DIR` 需校验路径不越界（支持文件名含 `..` 如 `logo..v2.png`，拦截路径段 `..`） | `theme-registry.test.ts` |
| C05 | KaTeX 字体与样式打包至 `dist/renderer/katex/` 并经回环挂载，离线 100% 渲染 | `render-pdf-e2e.test.ts` |
| C06 | 远程图片默认关闭；开启后严格按 `*` 或 URL 前缀（协议+host+port+路径边界）匹配并阻断私网 IP | `image-resolver.test.ts` |
| C07 | SVG 上传与远程图片均执行脚本/外链标签清洗 | `image-resolver.test.ts` |
| C08 | 配置 `API_KEY`/`API_KEYS` 时强制使用 `crypto.timingSafeEqual` 校验 Bearer 或 `X-API-Key` | `auth.test.ts` |
| C09 | `ConcurrencyGate` 队列满返回 `429` + `Retry-After`；取消排队立即移出等待者不泄漏槽位 | `concurrency-gate` 测试 |
| C10 | 输出格式通过 `OutputFormatRegistry` 抽象，首版内置 `pdf` 与 `preview-html` | `render-service` |
| C11 | 异步存储与事件通过 `JobStore` / `ArtifactStore` / `JobEventBus` 接口隔离，零依赖为默认实现 | `job-state-and-stores.test.ts` |
| C12 | 任务状态机转移严格受 `canTransitionJobStatus` 保护，终态不可逆 | `job-state-and-stores.test.ts` |
| C13 | 运行中任务取消触发 `AbortSignal`，立即销毁 Playwright Context 释放并发槽位 | `async-jobs-e2e.test.ts` |
| C14 | 产物支持 TTL 自动清扫、`consumeOnce` 阅后即焚及进程优雅退出全量清除 | `job-state-and-stores.test.ts` |

## 四、M06 架构校准：轻量单图资产舞台（Asset Stage）与 CDP 超分截屏

自 `0.6.0`（M06）起，在不影响既有 `HeadlessPagedRuntime` 分页文档链路的前提下，新增一条并行、绕开 Paged.js 的轻量单图资产渲染通道：

```mermaid
flowchart LR
    Req["POST /api/v1/render/{mermaid,echarts}"] --> Norm["AssetRenderService<br/>两级默认值兜底 + 像素硬上限预检"]
    Norm --> Gate["ConcurrencyGate + BrowserPool<br/>(严格断网 + 仅回环)"]
    Gate --> Stage["window.__MORPHDOC_RENDER_ASSET__<br/>轻量单图舞台（跳过 Paged.js）"]
    Stage -->|"format=svg"| SvgOut["规范化矢量 SVG 直出"]
    Stage -->|"format=png/webp/jpeg"| CdpOut["CDP Page.captureScreenshot<br/>(captureBeyondViewport + scale 超分)"]
```

- **底层能力同源（当前基线 `0.9.2`）**：几何规划、安全校验、主题元数据与独立渲染原语下沉至 `@tidaltolabs/markdown-echarts@0.9.2`、`@tidaltolabs/markdown-mermaid@0.9.2` 与 `@tidaltolabs/markdown-document@0.9.2` / `@tidaltolabs/markdown-docx@0.9.2`（含 CJK 强调修复、脱敏诊断汇总、安全 HTML 与方案 C `htmlMode` 分级路由），服务端只负责参数归一化、安全边界校验与 CDP 栅格化交付；并对外提供零重依赖 `/contracts`（含只读白名单、`ASSET_RENDER_PRESETS`、`DOCX_HTML_MODES` 与脱敏诊断 DTO）与 `/client` 子路径。
- **零浏览器预检**：`/api/v1/validate/{mermaid,echarts}` 直接在 Node 侧调用同源校验器，不申请浏览器槽位。
