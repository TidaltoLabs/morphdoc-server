---
title: M03 · 容器交付、端到端验证与基线冻结
type: milestone
status: completed
version: 0.3.0
updated: 2026-12-10
---

# M03 · 容器交付、端到端验证与基线冻结（0.3.0）

## 1. 目标

完善生产级多阶段容器镜像、Compose 零依赖编排与端到端冒烟验证脚本，完成覆盖率门禁与 `eng-audit` 机械+逻辑一致性审查，冻结可交付开源基线。

## 2. 范围与非目标

- **范围**：`Dockerfile`、`deploy/compose.yaml`、`scripts/smoke-server.mjs`、全覆盖率门禁核验、`docs/reviews/R1-baseline-audit.md`。
- **非目标**：向远端 GitHub 推送代码或发布 npm 包（需用户确认且在发布前切回 npm 版 `@tidaltolabs/markdown-document`）。

## 3. 前置调研

参考 `report-pdf-service/Dockerfile`（Noto CJK + Fandol 别名 + Emoji + Chromium 层缓存）与 `MorphDoc/deploy/Dockerfile`。

## 4. 交付物清单

- `Dockerfile` 与 `deploy/compose.yaml`
- `scripts/smoke-server.mjs`
- `docs/reviews/R1-baseline-audit.md`

## 5. 验收门禁

- `[x]` `pnpm run check` 全部通过且满足覆盖率门禁（Lines 81.66%、Statements 80.75%、Functions 81.48%，核心安全与配置模块 95%–100%）
- `[x]` `pnpm run smoke` 真实 HTTP 进程冒烟全通（`syncPdfBytes=33726`, `asyncPdfBytes=79380`）
- `[x]` `eng-audit` 机械五项 + 逻辑四项审查通过并归档（`docs/reviews/R1-baseline-audit.md`）

## 6. 进度记录

- 2026-12-10：完成 `Dockerfile`、`deploy/compose.yaml`、`scripts/smoke-server.mjs`、`README.md` 与 `R1` 基线审查归档，修复 `markdown-block-styler` 直接依赖声明并全量验收通过，冻结 `v0.3.0`。
