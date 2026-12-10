---
title: R2 · 代码审查 18 项问题修复复审报告（morphdoc-server）
type: review
status: passed
updated: 2026-12-10
---

# R2 · 代码审查问题修复复审报告（`morphdoc-server`）

> 复审范围：完整代码审查提出的 **18 项问题（`P0-1..P0-5`、`P1-1..P1-8`、`P2-1..P2-5`）** 修复状态核验、回归测试覆盖检查与真实 Chromium 全链路验证。

---

## 一、18 项审查修复闭环矩阵

| 编号 | 归属仓库 | 严重度 | 核心修复与复审证据 | 状态 |
| --- | --- | --- | --- | --- |
| **P0-1** | `morphdoc-server` | P0 | [src/server.ts](../../src/server.ts)：SSE `/api/v1/jobs/:jobId/events` 改为校验任务存在后立即 `reply.hijack()` 与 `writeHead(200)`；提前声明 `heartbeat` / `cleanup` / `pendingLive`；订阅期间缓存实时事件，按 `seq > lastSentSeq` 严格去重回放并支持 `Last-Event-ID`，彻底消除 `ERR_HTTP_HEADERS_SENT`、TDZ 异常与重复/乱序事件。 | ✅ 已闭环 |
| **P0-2** | `morphdoc-server` | P0 | [src/jobs/job-coordinator.ts](../../src/jobs/job-coordinator.ts)：移除 `canTransitionJobStatus` 终态自环，消除取消竞态下的重复 `cancelled` 事件；`submit()` 新增 `pendingAcquireCount` + `gate.getStats()` 前置容量检查，满队列直接返 HTTP `429 QUEUE_FULL`（含 `Retry-After: 5`）；`runJob` 落盘前后及取消分支均校验状态并自动清理孤儿产物。 | ✅ 已闭环 |
| **P0-3** | `morphdoc-server` | P0 | [src/security/image-resolver.ts](../../src/security/image-resolver.ts)：实现 `stripIpHostFormatting` 与完整 8 组 `parseIpv6Groups`，精确拦截 `[::1]`、`[::ffff:7f00:1]`、`[fe80::1%eth0]`、`[fd12:...]`、`[64:ff9b::...]` 等内网/映射 IPv6；新增 `parseAndValidateDataImageUri` 与强化的 `assertSafeSvgMarkup`，对全部 `data:` 内联图片强制校 MIME 白名单、解码体积、二进制魔数与 SVG 脚本/外链。 | ✅ 已闭环 |
| **P0-4** | `markdown-document` | P0 | 跨仓联动验证通过：传入完整 `ExportConfig`（`marginMode: "theme"` + `pageDecorationsMode: "theme"`）搭配 `gov-red-standard` 时，完整保留 `37mm/28mm` 主题边距。 | ✅ 已闭环 |
| **P0-5** | `markdown-document` | P0 | 跨仓联动验证通过：`includeCover: true` 与 `formal-report` / `slate` 兜底封面均正确生成 `cover` 语义区域并在 `Paged.js` 真实分出独立封面页，`bodyPageCount = pageCount - 1`。 | ✅ 已闭环 |
| **P1-1** | `morphdoc-server` | P1 | [src/runtime/browser-pool.ts](../../src/runtime/browser-pool.ts) & [src/server.ts](../../src/server.ts)：为浏览器池引入 `BrowserPoolState`（`"cold" \| "starting" \| "ready" \| "idle" \| "closed"`）与 `isReadyForTraffic()`；15 分钟空闲回收后转为 `"idle"` 而非退回冷态，`/health/ready` 在 `"ready"` 或 `"idle"` 时返回 HTTP `200`（并透出 `browserState`），彻底解决 K8s Readiness 探针死锁。 | ✅ 已闭环 |
| **P1-2** | `markdown-document` | P1 | `createMermaidLoader` 通过 `try ... finally` 恢复 `baseConfig`，保障 `sequenceDiagram` 降级不影响后续 `flowchart` 的 `elk` 布局。 | ✅ 已闭环 |
| **P1-3** | `markdown-document` | P1 | 透传 `mermaidAutoFallback` 选项并通过是否存在媒体块及 `MutationObserver` 精准区分 `rendering_media` 与 `paginating` 阶段（通过 `preview-html` 异步 SSE 阶段顺序实测）。 | ✅ 已闭环 |
| **P1-4** | `morphdoc-server` + `markdown-document` | P1 | [src/formats/render-service.ts](../../src/formats/render-service.ts)：`prepareDocument` 改用轻量 `parseDocumentFrontMatter` 预解析主题与标题，整条请求仅执行 1 次完整 `renderMarkdown`；`renderSync` 将 `prepareDocument` 与图片拉取纳入 `timeoutController` + `outerSignal` 取消边界。 | ✅ 已闭环 |
| **P1-5** | `morphdoc-server` | P1 | [src/themes/theme-registry.ts](../../src/themes/theme-registry.ts) & [src/server.ts](../../src/server.ts)：引入 `ThemeAssetForbiddenError`（403）与 `ThemeAssetNotFoundError`（404）；`/renderer/katex/*` 同样增加 `realpath` 符号链接逃逸校验与类型白名单，彻底杜绝非法路径或缺失资源泄漏 `500`。 | ✅ 已闭环 |
| **P1-6** | `markdown-document` | P1 | 配置 Zod Schema 校验 CSS 颜色合法性，通过 E2E 验证非法 `header.color` 直接返回 HTTP `400`。 | ✅ 已闭环 |
| **P1-7** | `markdown-document` + `morphdoc-server` | P1 | 锁定 `@mdit/plugin-*` 至 `markdown-it@^14` 兼容版本并同步更新 `pnpm-lock.yaml`，`pnpm peers check` 返回 0 警告。 | ✅ 已闭环 |
| **P1-8** | `morphdoc-server` | P1 | [src/server.ts](../../src/server.ts)：先初始化 `app` 再构造 `ThemeRegistry`；`bodyLimit` 依据 `MAXIMUM_TOTAL_IMAGE_BYTES` 的 base64 膨胀上调至足够容纳 15 MiB 素材上传；`/artifact` 补齐 `filename="document.pdf\|html"` 与 `X-Body-Page-Count` / `X-Render-Ms` / `X-Blocked-Requests`。 | ✅ 已闭环 |
| **P2-1** | `morphdoc-server` | P2 | [Dockerfile](../../Dockerfile)：最终运行镜像层显式拷贝 `LICENSE` 与 `NOTICE`，满足 Apache-2.0 分发合规要求。 | ✅ 已闭环 |
| **P2-2** | `markdown-document` | P2 | 未知语言代码块高亮降级复用共享 HTML 转义器，无每次新建 `MarkdownIt` 开销。 | ✅ 已闭环 |
| **P2-3** | `morphdoc-server` | P2 | [src/security/image-resolver.ts](../../src/security/image-resolver.ts)：`downloadRemoteImage` 与 `createImageResolver` 透传外部 `AbortSignal` 并跳过共享缓存防取消污染；`User-Agent` 对齐为 `morphdoc-server/0.3.0`。 | ✅ 已闭环 |
| **P2-4** | `morphdoc-server` | P2 | [src/formats/render-service.ts](../../src/formats/render-service.ts)：`executePreviewHtml` 将 `onStage("printing")` 调整至 `page.evaluate(...)` 完成之后保持阶段单调；元数据兜底采用新对象浅拷贝不修改入参。 | ✅ 已闭环 |
| **P2-5** | 双仓 | P2 | 补齐 [tests/config-and-security.test.ts](../../tests/config-and-security.test.ts)、[tests/job-state-and-stores.test.ts](../../tests/job-state-and-stores.test.ts)、[tests/theme-registry.test.ts](../../tests/theme-registry.test.ts)、[tests/async-jobs-e2e.test.ts](../../tests/async-jobs-e2e.test.ts) 与 [tests/render-pdf-e2e.test.ts](../../tests/render-pdf-e2e.test.ts) 全套回归测试。 | ✅ 已闭环 |

---

## 二、复审实测结果

| 门禁命令 | 实测结果 | 核心指标 |
| --- | --- | --- |
| `pnpm peers check` | ✅ 通过 | `No peer dependency issues found` |
| `pnpm run check`（`build` + 双端 `typecheck` + `vitest run --coverage`） | ✅ 通过 | 5 个测试文件 **20 / 20** 测试全通过（含真实 Playwright Chrome E2E） |
| **v8 测试覆盖率（`All files`）** | ✅ 达标（里程碑 ≥ 80% / 全局 ≥ 75%） | Statements **`81.52%`** / Branches **`71.41%`** / Functions **`82.12%`** / Lines **`82.39%`** |
| `pnpm run smoke` | ✅ 通过 | `{"ok":true,"themesCount":15,"syncPdfBytes":33726,"asyncPdfBytes":78918}` |

## 三、复审结论

- `P0`（5/5）、`P1`（8/8）、`P2`（5/5）全部 **18 / 18** 验证通过；下游 `big-data-project` 与 `MorphDoc` 未受任何非预期修改。具备执行下一阶段「GitHub 建仓与发版 → 锁定公开 npm 包 → MorphDoc 0.7.2 迁移」条件。
