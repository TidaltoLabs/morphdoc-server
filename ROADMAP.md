---
title: morphdoc-server 路线图
type: roadmap
status: active
updated: 2026-12-19
---

# ROADMAP.md

本文件是 `TidaltoLabs/morphdoc-server` 里程碑与版本号映射的唯一权威。变更记录见 [CHANGELOG](CHANGELOG.md)，开发规约见 [AGENTS](AGENTS.md)。

> **全生态锁步策略（自 `v0.6.0` 起生效）**：`morphdoc-server` 与 `TidaltoLabs/markdown-kit` 全生态保持主次版本号严格同步对齐（当前封板基线 **`0.9.2`**），消费同一锁步版本的基础包。

## 里程碑规划

| 里程碑 | 版本 | 目标 | 状态 |
| --- | --- | --- | --- |
| [M01 · 安全底座、全量参数与同步渲染引擎](docs/milestones/M01-sync-render-foundation.md) | `0.1.0` | 自包含浏览器池、15 套主题+本地扩展、类 vLLM 鉴权、受控远程图片白名单、全量 `ExportConfig v4` 与同步 PDF/HTML 接口 | ✅ 已验收 |
| [M02 · 异步任务引擎、端口抽象与过程可观测性](docs/milestones/M02-async-jobs-and-observability.md) | `0.2.0` | `JobStore`/`ArtifactStore`/`JobEventBus` 标准端口与零依赖默认实现、异步任务状态机、SSE 阶段事件流与取消控制 | ✅ 已验收 |
| [M03 · 容器交付、端到端验证与基线冻结](docs/milestones/M03-container-delivery-and-freeze.md) | `0.3.0` | 多阶段容器 Dockerfile、Compose 零依赖编排、全链路冒烟脚本与 `eng-audit` 审查基线冻结 | ✅ 已验收 |
| M04 · 输出格式扩展（DOCX 引擎集成与双变体基座） | `0.4.z` | 基于 `@tidaltolabs/markdown-docx` 接入可选 DOCX 渲染（同步+异步）、Library 导出、`FONT_PACK_ROOT` 字体包加载及 `:0.4.1`/`:0.4.1-full` 双架构基座镜像 | ✅ 已验收 |
| M05 · 公开文档预处理、主题资产端点与受校验字体包基座 | `0.5.0` | 接入 `@tidaltolabs/markdown-font-pack` 与 `@tidaltolabs/markdown-document@0.2.0`，暴露公开主题 CSS/资产、字体包 Web 端点及纯 Node 端文档预处理接口 | ✅ 已验收 |
| [M06 · 高清图表资产渲染引擎与零浏览器校验](docs/milestones/M06-asset-rendering-engine.md) | `0.6.0` | 精确锁定全生态 `0.6.0`，新增轻量单图舞台与 CDP 超分截屏，支持 Mermaid 与 ECharts YAML 直出超分 PNG/WebP/JPEG/SVG、零浏览器校验、预设与两级默认值兜底 | ✅ 已验收 |
| M07 · 契约/客户端子路径收口与 `markdown-kit` 同步封板 | `0.7.0`–`0.9.2` | 已发布 **`v0.8.0` / `v0.8.1` / `v0.8.2` / `v0.9.0` / `v0.9.1` / `v0.9.2`**（npm + 双架构 GHCR `0.9.2` / `0.9.2-full`）：导出零依赖 `/contracts` 与 `/client`；`0.9.0` 接入安全 HTML 双向混合解析与方案 C HTML→DOCX 路由；`0.9.1` 补齐 CJK 强调修复、HTML 卡片 Paged.js 防跨页与脱敏诊断契约；`0.9.2` 消除二次 `renderInline` 渲染并补齐 4 端点回归 | ✅ 已发布 |
| M08 · 分布式适配器、批量抽图与 Webhook 事件通知 | `0.9.x+`（规划） | 规划提供 Redis `JobStore`、S3/MinIO `ArtifactStore`、Markdown 卡片长图/整篇批量抽图与状态转移 Webhook 回调订阅器 | ⏳ 未来扩展 |

## 决策索引

- [D1 · 独立无头服务仓与共享文档底座分工](docs/decisions/D1-standalone-service-and-shared-core.md)
- [D2 · 可插拔存储端口与零依赖默认实现](docs/decisions/D2-pluggable-ports-with-zero-dep-defaults.md)
- [D3 · 轻量鉴权与受控远程图片白名单策略](docs/decisions/D3-security-auth-and-remote-image-allowlist.md)
