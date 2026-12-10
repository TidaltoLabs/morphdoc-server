---
title: MorphDoc Server 与 report-pdf-service 基线取证
type: research
status: completed
updated: 2026-12-10
---

# 01 · MorphDoc Server 与 report-pdf-service 基线取证

| 断言 | 结论 | 证据来源 |
| --- | --- | --- |
| A1：`MorphDoc/apps/server` 非自包含 | **证实** | `[源码实测]` `MorphDoc/apps/server/src/pdf-engine.ts` 依赖外部前端 `/preview-frame.html?target=pdf` |
| A2：`report-pdf-service` 的单容器沙箱可直接复用与增强 | **证实** | `[源码实测]` `big-data-project/report-pdf-service` 已验证 esbuild IIFE + 回环 `/renderer/*` + `--host-resolver-rules` + WebSocket 拦截 + `/dev/shm` 自检测 |
| A3：KaTeX 与 15 套主题字体资产必须通过回环挂载 | **证实** | `[源码实测]` `markdown-theme-github` 引用 `github/*.woff2`、`markdown-theme-assets` 提供 `official-fonts/*.woff2`，且 Chromium 禁止访问外网 |
| A4：公网/内网混用场景需要按需 API Key 鉴权与图片白名单 | **证实** | `[需求+规范]` 内网默认直连不加鉴权，公网场景提供类似 vLLM 的单/多 `API_KEY` 开关；远程图片默认关闭，开启后须限制 URL 前缀或显式 `*` 且阻断私网 IP |
