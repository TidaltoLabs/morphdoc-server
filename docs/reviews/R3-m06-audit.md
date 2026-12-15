---
title: R3 · M06 高清图表资产渲染引擎与零浏览器校验一致性审查报告
type: review
status: approved
version: 0.6.0
updated: 2026-12-15
---

# R3 · M06 高清图表资产渲染引擎与零浏览器校验一致性审查报告

> [!NOTE]
> 审查对象：`morphdoc-server` `0.6.0`（对应 `M06` 里程碑）及联动包 `tidaltolabs-morphdoc`（`morphdoc-py`）`0.6.0`。

## 1. 版本锁步与依赖一致性核查

- `package.json` 版本号已升级为 `0.6.0`，全部 `@tidaltolabs/*` 依赖精确锁定至 `0.6.0`（含新增 `@tidaltolabs/markdown-mermaid@0.6.0`）。
- `pnpm-workspace.yaml` 已移除过时的旧版本 `overrides`，并配置 `minimumReleaseAgeExclude: ['@tidaltolabs/*']` 保障同日新发锁步包可解析安装，`pnpm-lock.yaml` 已通过 `pnpm install` 刷新。
- `morphdoc-py` 同步升版至 `0.6.0`，与服务端能力及接口契约保持一致。

## 2. 架构与接口契约核查

- 共享类型抽取至无 DOM 依赖的 `src/formats/asset-types.ts`，`tsconfig.json` 与 `tsconfig.renderer.json` 分离编译隔离干净。
- `src/renderer/index.html` 与 `src/renderer/entry.ts` 新增轻量单图舞台 `#asset-stage` 与 `window.__MORPHDOC_RENDER_ASSET__`，复用底层 `@tidaltolabs/markdown-mermaid` 与 `@tidaltolabs/markdown-echarts` 原语，不在服务端复制渲染解析逻辑。
- `src/formats/asset-service.ts` 实现两级默认值兜底（环境变量默认 -> 预设 -> 请求覆写）、CDP 超分截屏及抗 OOM 上限（单边/总像素/输出字节/源码字节限制）。
- `src/server.ts` 新增 `/api/v1/render/mermaid`、`/api/v1/render/echarts`、`/api/v1/validate/mermaid`、`/api/v1/validate/echarts` 并在 `/api/v1/capabilities` 中声明 `assets` 能力；`src/index.ts` 完成库导出。

## 3. 验证记录

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 构建、双端类型检查与覆盖率测试 | `pnpm run check` | 通过：7 个测试文件、29/29 用例全通过；全仓覆盖率 Stmts 82.39% / Branch 71.76% / Funcs 82.22% / Lines 83.33%；`src/config.ts` Stmts 96.15% / Funcs 100% / Lines 97.61%；`src/formats/asset-service.ts` Stmts 82% / Lines 83.07% |
| 真实 HTTP 进程全链路冒烟 | `pnpm run smoke` | 通过：`{"ok":true,"themesCount":15,"syncPdfBytes":33730,"asyncPdfBytes":78918,"mermaidPngBytes":17066,"echartsPngBytes":67011}` |
| `morphdoc-py` 联动检查 | `uv run --extra dev ruff check . && mypy src tests && pytest --cov=tidaltolabs.morphdoc --cov-fail-under=85` | 通过：ruff/mypy 零报错，19 passed，总覆盖率 93.16% |

## 4. 结论

满足 `M06` 全部验收门禁与 `AGENTS.md` 覆盖率要求，审查通过，准予归档并进入 `v0.6.0` 本地提交与发布流程。
