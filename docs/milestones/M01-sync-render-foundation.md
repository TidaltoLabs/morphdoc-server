---
title: M01 · 安全底座、全量参数与同步渲染引擎
type: milestone
status: completed
version: 0.1.0
updated: 2026-12-10
---

# M01 · 安全底座、全量参数与同步渲染引擎（0.1.0）

## 1. 目标

建成独立可运行的无头 HTTP 同步渲染服务端：继承 `report-pdf-service` 强安全与自包含底座，补齐 `MorphDoc` 全部 15 套主题、本地扩展主题、完整 `ExportConfig v4`、受控远程图片白名单及类 vLLM 轻量鉴权。

## 2. 范围与非目标

- **范围**：`config.ts`、`security/*`、`themes/*`、`runtime/*`、`renderer/*`、`formats/*`、同步路由 `/health*`、`/api/v1/capabilities`、`/api/v1/themes*`、`/api/v1/render/{pdf,preview-html}`、`/renderer/*`。
- **非目标**：异步任务队列与 SSE（归 M02）、容器编排（归 M03）。

## 3. 前置调研

已完成 [01 · 基线取证](../research/01-baseline-audit.md) 及决策 `D1`、`D3`。

## 4. 交付物清单

- 服务端配置、鉴权、SSRF 守卫、受控图片解析、15+N 主题注册中心
- 并发门控、Playwright 浏览器池、esbuild 渲染包 + KaTeX 本地资产打包
- 同步渲染 API 与单元测试 + 真实 Chromium E2E 测试

## 5. 验收门禁

- `[x]` `pnpm run build` 与 `pnpm run typecheck` 通过
- `[x]` 15 套主题全部正确枚举且无路径穿越风险
- `[x]` 同步 PDF 与分页预览 HTML 真实 Chromium E2E 通过（含 KaTeX、ECharts、Mermaid、4 类画像）
- `[x]` 鉴权、回环 403、图片白名单与私网阻断测试通过

## 6. 进度记录

- 2026-12-10：完成骨架与文档、M01 全部核心代码及 12 项单元+真实 Chromium 集成测试验收（全局 Lines 覆盖率 79.16%，核心安全与配置模块 95%–100%）。
