# AGENTS.md

本文件适用于 `TidaltoLabs/morphdoc-server` 仓库根目录及其所有子目录。`CLAUDE.md` 为指向本文件的相对软链接。

## 1. 语言与代码规范

- 所有文档、提交说明、进度汇报与代码注释（文件头、类/接口、函数/方法 JSDoc、复杂逻辑行内说明）强制使用**简体中文**（标识符、命令、提交前缀除外）。
- Mermaid 图表中的中文标题和节点文字必须使用英文双引号包裹。
- 提交前缀使用标准英文（`feat:` / `fix:` / `docs:` / `chore:`），正文使用简体中文。

## 2. 技术栈约束与核心原则

- **运行时**：Node.js `>=22.0.0`（`.nvmrc` 与容器锁定 `26.13.1`）、TypeScript strict 模式、Fastify 5、Playwright Core、esbuild、Zod 4。
- **共享文档核心**：通过 `@tidaltolabs/markdown-document` 消费 `ExportConfig v4`、语义文档、安全 Markdown 渲染与浏览器端分页装配器，严禁在本仓库重造两套 Markdown 解析逻辑。
- **无头自包含**：浏览器分页页面仅通过本机回环 `/renderer/*` 挂载并加载本地静态 KaTeX/主题资产，不依赖任何外部前端站点。
- **Chromium 永不出网**：即使开启服务端远程图片抓取，图片也必须在 Node 侧经过白名单与私网防护后转为 `data:` 内联再进入渲染；Chromium 进程自身永远保持 `--host-resolver-rules` 断网 + 全量 route/WebSocket 拦截。

## 3. 明确不做的事（能力边界）

1. **不做持久化业务数据库与文档历史管理**：不建立用户表、权限体系、文档编辑历史或长期归档存储；异步任务状态与产物仅保留短生命周期 TTL（默认 15 分钟）。
2. **不做多租户计费与控制台前端**：可视化编辑与预览控制台归 `MorphDoc`；本服务仅提供无头 HTTP/SSE 接口与健康探针。
3. **当前默认不内置 Webhook 回调与 Redis/S3 具体适配器**：仅固化 `OutputFormatHandler`、`JobStore`、`ArtifactStore`、`JobEventBus` 标准扩展端口，分布式适配器留待 `ROADMAP.md` `M08` 规划迭代（DOCX 可选格式已在 M04 通过 `@tidaltolabs/markdown-docx` 接入，默认轻量镜像仍保持零外部二进制依赖并优雅降级）。
4. **不将无认证监听暴露于未说明的公网环境**：未配置 `API_KEY`/`API_KEYS` 时默认绑定 `127.0.0.1`；若显式监听非回环地址且未配 Key，启动日志必须输出显式安全警告。

## 4. 版本号规则（x.y.z）

- **全生态锁步策略（自 `v0.6.0` 起生效）**：`morphdoc-server` 与 `TidaltoLabs/markdown-kit` 全 14 仓保持主次版本号严格同步对齐（当前封板基线 **`0.8.1`**）。
- `x`：破坏性公开 HTTP API 契约变更时递增（`x=1` 表示首个对外稳定 1.0 契约版）。
- `y`：与 `markdown-kit` 主次基线或里程碑演进对齐（如 `0.6.0`、`0.7.0`、`0.8.x`）。
- `z`：同主次基线内增量交付或兼容性修复递增；发版必须同步 `ROADMAP.md` 与 `CHANGELOG.md`。

## 5. 验收门禁（可判真伪）

每个里程碑验收前必须全部通过：

1. `[ ]` `pnpm run build`（服务端 `tsc` + 浏览器 esbuild IIFE 与 KaTeX 资产打包）通过；
2. `[ ]` `pnpm run typecheck`（服务端与浏览器渲染端双 tsconfig）零错误；
3. `[ ]` `pnpm run test:coverage` 全部单元与真实 Playwright Chromium 端到端测试通过，且覆盖率满足：
   - 全局语句/行/函数覆盖率 `>= 75%`（当前门禁线）；
   - 当前里程碑核心模块覆盖率 `>= 80%`；
   - 核心纯函数（`config.ts`、`security/auth.ts`、`security/ssrf-guard.ts`、`security/image-resolver.ts` 策略函数、任务状态机）行与语句覆盖率 `>= 95%`（力争 `100%`）；
4. `[ ]` `pnpm run smoke` 真实 HTTP 服务同步 PDF 与异步任务全链路冒烟通过；
5. `[ ]` 文档五件套与 `docs/reviews/` 审查记录已落盘更新。
