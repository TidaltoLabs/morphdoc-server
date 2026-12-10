---
title: R1 · v0.3.0 工程一致性与基线审查
type: review
status: passed
updated: 2026-12-10
---

# R1 · v0.3.0 工程一致性与基线审查

## 一、机械与工程结构五项审查

| 审查项 | 结果 | 证据与说明 |
| --- | --- | --- |
| 顶层五件套（`README` / `AGENTS`+`CLAUDE`软链 / `ROADMAP` / `CHANGELOG` / `.gitignore`） | ✅ 通过 | 公理仅存于 `AGENTS.md`，路线图唯一真源为 `ROADMAP.md` |
| 五目录齐全与索引对齐（`research` / `decisions` / `architecture` / `milestones` / `reviews`） | ✅ 通过 | 全部文件带 `title`/`type`/`status`/`updated` YAML frontmatter |
| 编号与引用唯一性 | ✅ 通过 | 决策 `D1–D3`、架构 `A1`（约束 `C01–C14`）、里程碑 `M01–M03` 无断号或撞号 |
| 版本号绑定一致 | ✅ 通过 | `M01 -> 0.1.0`、`M02 -> 0.2.0`、`M03 -> 0.3.0`，`package.json` 为 `0.3.0` |
| 构建与依赖完整性 | ✅ 通过 | `@tidaltolabs/markdown-block-styler` 已显式列为直接依赖，真实进程 `node dist/index.js` 无模块缺失 |

## 二、逻辑与门禁实测结果

- **`pnpm run check`**（`tsc` + `esbuild` + 双 `typecheck` + `vitest run --coverage`）：
  - **5 个测试文件，19 项单测与真实 Playwright Chromium 端到端测试全部通过**。
  - 实测覆盖率（`v8`）：
    - **All files**：Statements `80.75%` / Branches `70.69%` / Functions `81.48%` / Lines `81.66%`（全面达标 ≥ 75% 全局门禁）
    - `config.ts`：Lines `96.87%`、`security/auth.ts`：Lines `100%`、`security/ssrf-guard.ts`：Lines `95%`、`adapters/factory.ts`：Lines `100%`、`adapters/memory-job-store.ts`：Lines `91.66%`、`jobs/job-coordinator.ts`：Lines `83.8%`、`themes/theme-registry.ts`：Lines `88.23%`
- **`pnpm run smoke`**（真实 HTTP 子进程冒烟）：
  - 启动 `node dist/index.js`，验证未携 Key 401、15 套内置主题枚举、同步 PDF 输出（`33,726` 字节，`%PDF-`）、异步任务 + SSE 阶段流 + 产物阅后即焚下载（`79,380` 字节，`%PDF-`）及二次下载 `410` 全部通过。
- **公开发布前唯一前置动作（已登记于 `ROADMAP.md`）**：
  - 将 `package.json` 中 `"@tidaltolabs/markdown-document"` 从 `"file:../markdown-kit/repos/markdown-document"` 切换为 npm 已发布精确版本 `"0.1.0"` 后，再触发容器构建与发布。
