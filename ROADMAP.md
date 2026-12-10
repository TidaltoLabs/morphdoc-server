---
title: morphdoc-server 路线图
type: roadmap
status: active
updated: 2026-12-10
---

# ROADMAP.md

本文件是 `TidaltoLabs/morphdoc-server` 里程碑与版本号映射的唯一权威。变更记录见 [CHANGELOG](CHANGELOG.md)，开发规约见 [AGENTS](AGENTS.md)。

## 里程碑规划

| 里程碑 | 版本 | 目标 | 状态 |
| --- | --- | --- | --- |
| [M01 · 安全底座、全量参数与同步渲染引擎](docs/milestones/M01-sync-render-foundation.md) | `0.1.0` | 自包含浏览器池、15 套主题+本地扩展、类 vLLM 鉴权、受控远程图片白名单、全量 `ExportConfig v4` 与同步 PDF/HTML 接口 | ✅ 已验收 |
| [M02 · 异步任务引擎、端口抽象与过程可观测性](docs/milestones/M02-async-jobs-and-observability.md) | `0.2.0` | `JobStore`/`ArtifactStore`/`JobEventBus` 标准端口与零依赖默认实现、异步任务状态机、SSE 阶段事件流与取消控制 | ✅ 已验收 |
| [M03 · 容器交付、端到端验证与基线冻结](docs/milestones/M03-container-delivery-and-freeze.md) | `0.3.0` | 多阶段容器 Dockerfile、Compose 零依赖编排、全链路冒烟脚本与 `eng-audit` 审查基线冻结 | ✅ 已验收 |
| M04 · 输出格式扩展（DOCX 引擎集成与双变体基座） | `0.4.z` | 基于 `@tidaltolabs/markdown-docx` 接入可选 DOCX 渲染（同步+异步）、Library 导出、`FONT_PACK_ROOT` 字体包加载及 `:0.4.1`/`:0.4.1-full` 双架构基座镜像 | ✅ 已验收 |
| M05 · 分布式适配器与 Webhook 事件通知 | `0.5.z` | 基于既有标准端口提供 Redis `JobStore`、S3/MinIO `ArtifactStore` 与状态转移 Webhook 回调订阅器 | ⏳ 未来扩展 |

> 注：M03 发版前若消费尚未发布至 npm 的本地 `@tidaltolabs/markdown-document`，需在发布公开容器镜像前将 `package.json` 依赖锁定为 npm 正式版本 `0.1.0`。

## 决策索引

- [D1 · 独立无头服务仓与共享文档底座分工](docs/decisions/D1-standalone-service-and-shared-core.md)
- [D2 · 可插拔存储端口与零依赖默认实现](docs/decisions/D2-pluggable-ports-with-zero-dep-defaults.md)
- [D3 · 轻量鉴权与受控远程图片白名单策略](docs/decisions/D3-security-auth-and-remote-image-allowlist.md)
