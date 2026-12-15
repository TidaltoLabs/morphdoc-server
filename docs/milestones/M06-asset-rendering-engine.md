---
title: M06 · 高清图表资产渲染引擎与零浏览器校验
type: milestone
status: in_progress
version: 0.6.0
updated: 2026-12-15
---

# M06 · 高清图表资产渲染引擎与零浏览器校验（0.6.0）

## 1. 目标

在不破坏既有分页文档链路的前提下，基于锁步升级后的 `markdown-kit@0.6.0` 基础包（精确锁定 `@tidaltolabs/markdown-echarts@0.6.0` 与 `@tidaltolabs/markdown-mermaid@0.6.0`），为 `morphdoc-server` 新增面向 IM 卡片、汇报配图与 AI Agent 自检场景的**高清超分辨率图表资产直出与零浏览器静态校验能力**。

## 2. 范围与非目标

- **范围**：
  - 同步渲染端点：`POST /api/v1/render/mermaid`、`POST /api/v1/render/echarts`（支持 `png` / `webp` / `jpeg` / `svg`）；
  - 零浏览器校验端点：`POST /api/v1/validate/mermaid`、`POST /api/v1/validate/echarts`；
  - `GET /api/v1/capabilities` 增量返回 `assets` 能力描述（格式、预设、默认规格、像素上限、可用图表主题列表）；
  - 浏览器端独立轻量单图舞台 `window.__MORPHDOC_RENDER_ASSET__`（绕开 Paged.js 分页开销）+ CDP `Page.captureScreenshot` 超分截屏；
  - 两级默认值兜底（环境变量全局默认 + 请求级局部覆盖 + 场景预设 `preset`）与防 OOM 像素/体积硬上限；
  - 同步联动升级 `tidaltolabs-morphdoc`（`morphdoc-py@0.6.0`）Python SDK。
- **非目标（留待 M07/M08）**：
  - Markdown 连续卡片长图、文档多页截图、整篇 Markdown 批量抽图（归 M07）；
  - Redis `JobStore`、S3 `ArtifactStore` 与 Webhook 回调（归 M08）。

## 3. 锁步依赖基线

- `@tidaltolabs/markdown-echarts`: `0.6.0`
- `@tidaltolabs/markdown-mermaid`: `0.6.0`
- `markdown-kit` 全生态关联包（`markdown-document`、`markdown-docx`、`markdown-themes`、`paging-engine`、`paging-pdf`、`markdown-block-styler`、`markdown-font-pack` 等）统一对齐 `0.6.0`。

## 4. 接口契约与默认兜底规格

- **公共参数**：`format`（默认 `"png"`）、`preset`（`"im-card" | "hd" | "slide-16x9" | "print-300dpi" | "uhd-4k"`）、`width` / `height`、`outputWidth` / `outputHeight`、`scale`（默认由 `DEFAULT_ASSET_SCALE=2` 兜底，范围 `1~4`）、`padding`（默认 `16`）、`background`（支持 `"transparent"` 或颜色值，缺省跟随主题）、`quality`（默认 `92`）、`fileName`。
- **Mermaid 专属**：`code`、`theme`（默认 `DEFAULT_MERMAID_THEME="aurora-glass"`）、`layout`（`"auto" | "elk" | "dagre"`）、`fit`（`"intrinsic" | "width" | "contain"`）。
- **ECharts 专属**：`yaml`、`theme`（默认 `DEFAULT_ECHARTS_THEME`）、`autoExpand`（默认 `true`）、`autoPolish`（默认 `false`）。
- **安全硬上限环境变量**：`ASSET_MAX_EDGE_PX`（默认 `8192`）、`ASSET_MAX_TOTAL_PIXELS`（默认 `33554432`）、`ASSET_MAX_OUTPUT_BYTES`（默认 `20971520`）。

## 5. 验收门禁

- `[ ]` `pnpm run build` 与 `pnpm run typecheck` 零错误通过；
- `[ ]` `pnpm run test:coverage` 全部单元与真实 Playwright Chromium 端到端测试通过（含 `mermaid`/`echarts` 多格式超分渲染、透明底、尺寸/预设/默认兜底、零浏览器校验及防 OOM 上限测试），且满足 `AGENTS.md` 覆盖率门禁；
- `[ ]` `pnpm run smoke` 真实 HTTP 进程冒烟通过；
- `[ ]` `docs/reviews/` 一致性审查归档完成。
