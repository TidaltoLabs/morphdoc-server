# Changelog

本文件记录 `@tidaltolabs/morphdoc-server` 所有用户可感知的变更，格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [Unreleased]

- 准备多阶段容器交付与基线冻结（M03）。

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
