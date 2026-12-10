---
title: M02 · 异步任务引擎、端口抽象与过程可观测性
type: milestone
status: completed
version: 0.2.0
updated: 2026-12-10
---

# M02 · 异步任务引擎、端口抽象与过程可观测性（0.2.0）

## 1. 目标

建立标准化可插拔端口（`JobStore`、`ArtifactStore`、`JobEventBus`）及零依赖默认兜底适配器，提供异步任务提交、阶段进度查询、SSE 实时推送、产物下载/阅后即焚与取消能力。

## 2. 范围与非目标

- **范围**：`src/ports/*`、`src/adapters/*`、`src/jobs/*`、`/api/v1/jobs*` 路由。
- **非目标**：Redis/S3 远程驱动实现（归 M05）、Webhook 推送（归 M05）。

## 3. 前置调研

已完成决策 [D2 · 可插拔存储端口与零依赖默认实现](../decisions/D2-pluggable-ports-with-zero-dep-defaults.md)。

## 4. 交付物清单

- 标准端口与默认实现（Memory KV / LocalTemp / InMemoryBus）
- `AsyncJobCoordinator` 状态机与真实进度追踪
- 异步路由、SSE 流、单元测试与端到端测试

## 5. 验收门禁

- `[x]` 状态机与存储适配器单测全过（`job-state-and-stores.test.ts` 通过）
- `[x]` 真实 Playwright 异步提交 → SSE 阶段事件 → 下载 PDF → 阅后即焚/删除清理验证通过（`async-jobs-e2e.test.ts` 通过）
- `[x]` 排队与运行中任务取消能立即释放信号量与浏览器上下文

## 6. 进度记录

- 2026-12-10：完成 M02 标准端口与零依赖适配器实现、`AsyncJobCoordinator` 状态机与路由接入，5 个测试文件 19 项测试全绿（全局 Lines 覆盖率 81.65%）。
