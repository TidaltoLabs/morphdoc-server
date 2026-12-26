# Changelog

本文件记录 `@tidaltolabs/morphdoc-server` 所有用户可感知的变更，格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [Unreleased]

- 规划后续扩展里程碑：M07（Markdown 卡片长图、分页截图与整篇批量抽图）、M08（Redis/S3 分布式适配器与 Webhook 回调）。

## [0.9.2] - 2026-12-26

### 修复
- 全部 10 个 `@tidaltolabs/*` 依赖锁步升级至 `markdown-kit@0.9.2`：通过 `@tidaltolabs/markdown-html@0.9.2` 的零注入 `html_block` 源码区间隔离与 `@tidaltolabs/markdown-document@0.9.2` 统一复用 `renderMarkdownWithHtml`，彻底消除 `breaks: true/false` 下反转义星号/斜体/链接及多行 `$` 公式被二次渲染或产生重复 `<br><br>` 的缺陷，同时保留合法混合容器解析与块内反转义。
- 补齐 `tests/html-and-docx-mode-e2e.test.ts` 全链路回归（覆盖 `document` / `preview-html` / `pdf` / `docx`，9 文件 / 47 条测试全绿）。
- 同步更新 `src/server.ts` 兜底版本号、`deploy/compose.yaml` 与文档镜像标签至 `0.9.2` / `0.9.2-full`。

## [0.9.1] - 2026-12-26

### 新增与升级

- 全部 10 个 `@tidaltolabs/*` 依赖锁步升级至 `markdown-kit@0.9.1`：接入 CommonMark §6.2 CJK 强调修复（`cjkEmphasisPlugin` / `fixCjkEmphasis`，Web 与服务端 PDF/分页渲染 100% 同源一致）、HTML 卡片安全白名单与脱敏诊断汇总（`summarizeHtmlDiagnostics`），以及 Paged.js `.md-html-block` 防跨页与 `details > summary` 4 选择器兼容修复。
- `@tidaltolabs/morphdoc-server/contracts` 新增 `HtmlDiagnosticDto` 与 `HtmlDiagnosticSummaryDto`，`PreviewHtmlResponseDto` 追加可选 `htmlDiagnostics` / `htmlDiagnosticsSummary`。
- `POST /api/v1/render/preview-html` 增量返回脱敏后的 `htmlDiagnostics` 与 `htmlDiagnosticsSummary`；`POST /api/v1/render/pdf` 与 `POST /api/v1/render/docx` 增量返回 `X-Html-Diagnostics-Count`、`X-Html-Blocked-Count` 响应头。
- 扩充 `tests/html-and-docx-mode-e2e.test.ts`：新增 Web/服务端 CJK 同源一致性测试、真实 Chromium 下嵌套 `<details>` 展开与子卡片防跨页腰斩 E2E 测试，以及安全脱敏诊断金丝雀零回显全链路回归（9 文件 / 46 测试全绿）。
- 同步更新 `src/server.ts` 兜底版本号、`deploy/compose.yaml` 与文档镜像标签至 `0.9.1` / `0.9.1-full`。

## [0.9.0] - 2026-12-23

### 新增与升级

- 全部 `@tidaltolabs/*` 依赖锁步升级至 `markdown-kit@0.9.0`：接入安全 HTML 双向混合解析、缩进 HTML 表格/`<picture>`/`<details>` 内嵌图片提取修复与方案 C 分级混合 HTML→DOCX 路由。
- `/contracts` 导出零重依赖运行时常量与类型：`HTML_RAW_MODES`（`HtmlRawMode`）、`HTML_DETAILS_MODES`（`HtmlDetailsMode`）、`DOCX_HTML_MODES`（`DocxHtmlMode`）；扩展 `RenderDocumentRequestDto`、`RenderExportRequestDto` 与 `CapabilitiesResponseDto.html`。
- `/api/v1/render/document`、`/api/v1/render/pdf`、`/api/v1/render/preview-html`、`/api/v1/render/docx` 与异步 `/api/v1/jobs` 全面支持 `rawHtml`（`"safe" | "off"`，默认 `"safe"`）与 `detailsMode`（`"native" | "expand-all"`，预览默认 `"native"`、PDF/DOCX 默认 `"expand-all"`）；DOCX 接口暴露 `htmlMode`（`"auto" | "snapshot" | "raw-text"`，默认 `"auto"`，`rawHtml: "off"` 时强制降级为 `"raw-text"`）。
- `RenderService.prepareDocument` 打通 DOCX HTML 快照链路：仅对浏览器媒体捕获 `payloadDocument` 注入快照包装，保持主 `rendered.markdownBody` 干净，并把 `SHARED_HTML_BASE_CSS` 注入 `extraCss`（位于 `themeCss` 之后）。
- 新增 `tests/html-and-docx-mode-e2e.test.ts`（含 `htmlMode` 三模式、伪造快照围栏防御、XSS/SSRF 红队、缩进 HTML 图片提取、多页 PDF 与真实 Pandoc 3.9.0.2 OOXML 门禁）；增强 `scripts/smoke-server.mjs` 与 `release.yml` 双架构 `full` 容器 HTML DOCX 冒烟校验。
- 同步更新 `src/server.ts` 兜底版本号、`deploy/compose.yaml` 与文档镜像标签至 `0.9.0` / `0.9.0-full`。

## [0.8.2] - 2026-12-19

### 修复与升级

- 全部 `@tidaltolabs/*` 依赖锁步升级至 `markdown-kit@0.8.2`：修复带官方 YAML frontmatter（如 `config.layout: elk`、`config.theme: neutral`）的 Mermaid 图表在 `/api/v1/validate/mermaid` 与 `/api/v1/render/mermaid` 报错「未识别的结构图类型声明」的回归缺陷，同时拦截孤立未闭合 `---`、双段 frontmatter 与 block/flow `securityLevel` 覆写。
- `markdown-echarts@0.8.2` `./studio` 已脱离 `zod` 依赖。
- 同步更新 `src/server.ts` 兜底版本号、`deploy/compose.yaml` 与全部文档镜像标签至 `0.8.2` / `0.8.2-full`。

## [0.8.1] - 2026-12-19

### 新增与增强

- `@tidaltolabs/morphdoc-server/contracts` 导出零重依赖运行时常量白名单（`ASSET_OUTPUT_FORMATS`、`ASSET_PRESET_IDS`、`MERMAID_LAYOUT_MODES`、`MERMAID_FIT_MODES`）与 5 档预设描述表 `ASSET_RENDER_PRESETS`；`src/formats/asset-service.ts` 反向单源导入。
- `@tidaltolabs/morphdoc-server/client` 补齐 `getThemeAsset(themeId, assetPath, opts?)` 与 `getFontPackWebAsset(packId, packVersion, faceId, opts?)`（完整透传 `headers` 含 `etag`/`content-type` 与 `bytes`）。
- 全部 `@tidaltolabs/*` 依赖锁步升级至 `markdown-kit@0.8.1`。

### 瘦身与修复

- `ThemeRegistry.getDocxFonts()` 直接委托 `@tidaltolabs/markdown-document/node` 新增的 `readThemeFontAssets()`，彻底消除重复字体包解析逻辑，并透传 `allowedAssetExtensions` 白名单。
- 修复 `subscribeJobEvents` 跨 Chunk 切割 `\r\n\r\n` 边界导致漏识别帧分隔符的缺陷，以及误继承全局 HTTP `timeoutMs` 导致长任务 SSE 流被提前中断的问题。
- 修复契约漂移：`MermaidRenderRequestDto.fontSize` 修正为 `string | undefined`、`EChartsRenderRequestDto.layoutMode` 收窄为 `"card" | "expanded" | undefined`、`MORPHDOC_ENDPOINTS.themeAsset` 剥离 `assetPath` 前导 `/`。
- 校准 `README.md` 与 `deploy/compose.yaml` 全部镜像标签为 `0.8.1` / `0.8.1-full`，更新 `src/server.ts` 兜底版本号至 `0.8.1`，并补充 `/contracts` 与 `/client` 说明。

## [0.8.0] - 2026-12-19

### 新增

- 新增零重依赖子路径 `@tidaltolabs/morphdoc-server/contracts`（端点常量含 `fontPackWeb`、错误码、DTO 与 `parseServerTimingHeader`）。
- 新增零第三方依赖子路径 `@tidaltolabs/morphdoc-server/client`（`createMorphdocClient`、`MorphdocClientError`、Bearer / X-API-Key 鉴权、`Server-Timing` 解析、`AbortSignal`/超时控制与 SSE `subscribeJobEvents` 支持 `Last-Event-ID`、CRLF 分隔与无尾空行 EOF）。

### 变更与瘦身

- 全仓 `@tidaltolabs/*` 依赖锁步升级至 `markdown-kit@0.8.0`：移除 15 个旧主题包、`@tidaltolabs/markdown-themes-engine` 与 3 个旧 `markdown-paging*` 包，切换为 `@tidaltolabs/markdown-themes@0.8.0`。
- 将 `src/security/image-resolver.ts`、`src/themes/theme-registry.ts` 与 `src/formats/docx-service.ts` 委托收口至 `@tidaltolabs/markdown-document/node` 与 `@tidaltolabs/markdown-docx/{engine,theme}`，消除双份维护（保留 `getDocxFonts`、`UnsupportedThemeError` 400 映射、静态资产扩展名白名单与单页断网采集）。

### 修复

- `ThemeRegistry.readAsset` 严格保留静态资源扩展名白名单（阻断 `theme.json` / `theme.css` 等非资产文件暴露）并将目录/非文件异常统一映射为 404。
- `ThemeRegistry.readFontPackWebAsset` 恢复校验/读取异常降级与警告回调，并透传上游 `contentType`。
- `subscribeJobEvents` 延迟 `cleanup()` 至流消费完毕的 `finally` 块，修复 SSE 挂起期间 `AbortSignal` 与 `timeoutMs` 失效问题。
- CORS `Access-Control-Allow-Headers` 补充 `Last-Event-ID`，支持浏览器跨域 SSE 续订；同步清理 `src/server.ts` 兜底版本号至 `packageVersion` / `0.8.0`。

## [0.6.0] - 2026-12-15

### 新增

- 新增轻量单图资产渲染服务 `AssetService`（`src/formats/asset-service.ts`）与浏览器端独立舞台 `window.__MORPHDOC_RENDER_ASSET__`（绕开 Paged.js 分页，复用断网 `BrowserPool` 与 CDP `Page.captureScreenshot` 超分裁切 + 真透明通道支持）。
- 新增同步渲染接口 `POST /api/v1/render/mermaid` 与 `POST /api/v1/render/echarts`，支持 `png` / `webp` / `jpeg` / `svg` 输出、主题切换、透明底、逻辑尺寸 / `outputWidth` 目标像素反推、5 套开箱预设（`im-card` / `hd` / `slide-16x9` / `print-300dpi` / `uhd-4k`）及“环境变量全局默认 -> 预设 -> 请求参数”三级默认值兜底。
- 新增零浏览器静态校验接口 `POST /api/v1/validate/mermaid` 与 `POST /api/v1/validate/echarts`。
- `GET /api/v1/capabilities` 新增 `assets` 能力节点，暴露支持格式、预设清单、当前服务端默认值、像素/体积防 OOM 硬上限及全部可用 Mermaid/ECharts 主题元数据。
- `ServiceConfig`（`src/config.ts`）新增 `DEFAULT_ASSET_*` 与 `ASSET_MAX_*` 环境变量及防溢出边界钳位。

### 变更

- 全仓 `@tidaltolabs/*` 核心与主题包精确锁步对齐至 `markdown-kit@0.6.0`（含新增直接依赖 `@tidaltolabs/markdown-mermaid@0.6.0` 与升级 `@tidaltolabs/markdown-echarts@0.6.0`、`@tidaltolabs/markdown-document@0.6.0`、`@tidaltolabs/markdown-docx@0.6.0`），移除过时的 `pnpm-workspace.yaml` 旧版本 `overrides`。

## [0.5.0] - 2026-12-11

### 变更

- 删除手写 `font-pack-loader.ts`，全面接入 `@tidaltolabs/markdown-font-pack@0.1.0` 实现受校验字体包发现、字面解析与实时 SHA-256 读取。
- 升级核心依赖至 `@tidaltolabs/markdown-document@0.2.0` 与 `@tidaltolabs/markdown-docx@0.1.1`，并重构 `src/renderer/entry.ts` 复用 `@tidaltolabs/markdown-document/browser` 共享基元，消除重复内容块与解析实现。

### 新增

- 暴露公开无状态主题、资源与文档结构渲染端点：
  - `GET /api/v1/themes/:themeId/css`（支持 `?assetPrefix=/api` 前缀重写与 404 错误映射）
  - `GET /api/v1/themes/:themeId/assets/*`（支持内置/本地主题及 `_shared` 共享字体资源）
  - `GET /api/v1/font-packs/:packId/:packVersion/:faceId/web`（WOFF2 + `ETag` + `immutable` 缓存）
  - `POST /api/v1/render/document`（纯 Node 端 Markdown 安全 HTML 与语义文档结构渲染）
- `ThemeSummary` 补充 `bundled` 字段，`loadConfig` 兼容 `THEMES_LOCAL_DIR` 环境变量别名。

## [0.4.1] - 2026-12-10

### 新增

- 新增受校验字体包目录加载支持（环境变量 `FONT_PACK_ROOT` 及 `ServiceConfig.fontPackRoot`），对 `<packId>/<version>/font-pack.json` 执行防越界、防符号链接、字节长度与 SHA-256 校验；匹配成功的字面自动向内嵌渲染页面注入回环 WOFF2 `@font-face`（`GET /renderer/assets/font-packs/:packId/:packVersion/:faceId/web`）并向 DOCX 嵌入字体包 TTF。

### 修复

- 修复 `Release` 容器冒烟工作流在轻量标准变体 DOCX 503 检查后的 Shell `echo` 命令误写问题。

## [0.4.0] - 2026-12-10

### 新增

- 接入 `@tidaltolabs/markdown-docx@0.1.0` 与 `@tidaltolabs/markdown-document@0.1.1`（同步升级 `katex@^0.19.1`），向 `OutputFormatRegistry` 注册可选 `docx` 格式处理器（`DocxService`），暴露 `POST /api/v1/render/docx` 并在 `/api/v1/jobs` 中支持 `format: "docx"` 异步任务。
- 浏览器端 `renderer` 包集成 `MorphdocDocxMediaHost`，复用同一断网 Chromium 实例池执行 CSS 主题 Token 样式采样与高分辨率媒体/表格几何测量及 CDP 截图。
- `/api/v1/capabilities` 新增实时 `docx` 运行时探测状态；未安装 Pandoc `3.9.0.2` 的轻量环境下优雅降级返回 `503 DOCX_RUNTIME_UNAVAILABLE`。
- 拆分 `dist/index.js`（纯编程式 Library 导出）与 `dist/cli.js`（进程启动入口），新增 `extraCss` 渲染参数以及 `X-Echarts-Error-Count` / `X-Mermaid-Error-Count` 诊断响应头。
- 多阶段 `Dockerfile` 与 GHCR 双架构发布流水线拆分为标准轻量版（`:0.4.0` / `:latest`）与内置双架构（`amd64` + `arm64`）Pandoc `3.9.0.2` 全功能基座版（`:0.4.0-full` / `:full`）。

## [0.3.0] - 2026-12-10

### 新增

- 新增生产级双架构（`linux/amd64` + `linux/arm64`）多阶段 `Dockerfile`（Node 26 + Noto CJK / Fandol 别名 / Emoji + Playwright Chromium + `dumb-init` 非 root）与零依赖 `deploy/compose.yaml` 编排配置；官方镜像同步发布至 `ghcr.io/tidaltolabs/morphdoc-server`。
- 新增真实子进程端到端冒烟脚本 `scripts/smoke-server.mjs`（`pnpm run smoke`），覆盖鉴权、15 套主题、同步 PDF 与异步 SSE + 阅后即焚全链路。
- `/health` 版本号改为从 `package.json` 动态读取；补充完整 Docker 安装、自定义扩展镜像与环境变量配置指南 `README.md`。
- 完成基线一致性审查与 R2 全量修复复审（`docs/reviews/R1-baseline-audit.md`、`docs/reviews/R2-post-fix-review.md`），锁定 `@tidaltolabs/markdown-document@0.1.0` 公网发布版本并接入 npm OIDC Trusted Publishing 与 GHCR 双架构发布流水线。

### 修复

- 显式声明 `@tidaltolabs/markdown-block-styler` 为直接依赖，修复独立运行 `node dist/index.js` 时 pnpm 严格隔离模式下的 CSS 路径解析问题。

## [0.2.0] - 2026-12-10

### 新增

- 定义可插拔标准端口 `JobStore`、`ArtifactStore` 与 `JobEventBus`，并内置零依赖默认适配器（`InMemoryJobStore`、`LocalTempArtifactStore`、`InMemoryJobEventBus`）。
- 实现 `AsyncJobCoordinator` 有限状态机（`queued` / `running` / `completed` / `failed` / `cancelled` / `expired`）及全链路 `AbortSignal` 取消、TTL 自动清扫与 `consumeOnce` 阅后即焚。
- 暴露异步任务全套接口：`POST /api/v1/jobs`、`GET /api/v1/jobs/:jobId`、SSE `GET /api/v1/jobs/:jobId/events`、`GET /api/v1/jobs/:jobId/artifact` 与 `DELETE /api/v1/jobs/:jobId`。

## [0.1.0] - 2026-12-10

### 新增

- 建立单容器自包含无头渲染服务骨架，消费 `@tidaltolabs/markdown-document@0.1.0` 共享核心。
- 支持全量 `ExportConfig v4`、快捷平铺参数归一化、4 类文档画像（公文/简报/项目报告/标书）与 15 套官方内置主题 + `LOCAL_THEMES_DIR` 本地扩展。
- 实现类 vLLM 轻量 API Key 鉴权（`API_KEY` / `API_KEYS`）、回环 `/renderer/*` 保护、Chromium 断网防 SSRF、请求内 `resources[]` 图片上传及按需开启的远程图片白名单（`*` 或 URL 前缀）预抓取。
- 暴露 `/health*`、`/api/v1/capabilities`、`/api/v1/themes*`、`/api/v1/render/pdf` 与 `/api/v1/render/preview-html` 同步接口。
