---
title: D1 · 独立无头服务仓与共享文档底座分工
type: decision
status: accepted
updated: 2026-12-10
---

# D1 · 独立无头服务仓与共享文档底座分工

## 1. 背景

需要从企业数据中台内部 `report-pdf-service` 与 `MorphDoc` 服务端演进出一个可独立开源部署的无头 Markdown → PDF 服务。

## 2. 备选方案

- **方案 A**：将 HTTP 服务放入 `markdown-kit` 子仓。缺点：服务依赖 Fastify、Playwright、Docker 字体和异步队列，职责远超前端/Python 库。
- **方案 B**：渲染与配置核心抽离至 `@tidaltolabs/markdown-document`（纳入 `markdown-kit`），无头服务独立建仓 `TidaltoLabs/morphdoc-server`。

## 3. 决定

采纳 **方案 B**。

## 4. 理由

1. 服务端（`morphdoc-server`）与桌面/编辑器端（`MorphDoc`）保持同一排版渲染底座。
2. `morphdoc-server` 可围绕任务调度、容器隔离、鉴权与输出插件独立快速迭代。

## 5. 代价与风险

- 跨仓底座升级需通过 npm 版本锁定协调。

## 6. 推翻条件

若未来不再存在独立消费底座的桌面端，可合并仓库。
