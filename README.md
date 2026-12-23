# morphdoc-server

[![CI](https://github.com/TidaltoLabs/morphdoc-server/actions/workflows/ci.yml/badge.svg)](https://github.com/TidaltoLabs/morphdoc-server/actions/workflows/ci.yml)
[![Release](https://github.com/TidaltoLabs/morphdoc-server/actions/workflows/release.yml/badge.svg)](https://github.com/TidaltoLabs/morphdoc-server/actions/workflows/release.yml)
[![npm version](https://img.shields.io/npm/v/%40tidaltolabs%2Fmorphdoc-server)](https://www.npmjs.com/package/@tidaltolabs/morphdoc-server)
[![GHCR Image](https://img.shields.io/badge/ghcr.io-tidaltolabs%2Fmorphdoc--server-2496ED?logo=docker&logoColor=white)](https://github.com/TidaltoLabs/morphdoc-server/pkgs/container/morphdoc-server)
[![License](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)

无业务状态通用同源分页 Markdown 渲染、异步 PDF 与高保真 DOCX 导出无头服务（Headless Rendering Service for MorphDoc & TidaltoLabs Ecosystem）。

## 核心特性

- **双镜像变体 & 双架构支持**：
  - 轻量标准版（`0.9.0` / `latest`，Apache-2.0）：仅含 Node 26 + 中文字体 + 无头 Chromium，开箱渲染 PDF 与独立分页预览 HTML（DOCX 请求返回 `503 DOCX_RUNTIME_UNAVAILABLE`）；
  - 全功能基座版（`0.9.0-full` / `full`）：在标准版上内置双架构 SHA256 校验的官方 Pandoc `3.9.0.2`，开箱同步/异步支持高保真 Word（`.docx`）导出，也是 `MorphDoc Web` 官方基础镜像。
- **单容器自包含 & 编程式 Library 集成**：支持 CLI 独立启动（`node dist/cli.js`）及作为 npm Library（`createMorphdocServer` / `RenderService` / `DocxService`）在进程内编程式拉起。
- **全量继承 MorphDoc 排版能力**：支持 `ExportConfig v4`、4 类语义文档画像（`official` 公文 / `briefing` 简报 / `project-report` 项目报告 / `tender` 标书）、15 套内置主题 + `LOCAL_THEMES_DIR` 扩展、受校验字体包（`@tidaltolabs/markdown-font-pack` / `FONT_PACK_ROOT`）、KaTeX 0.19.1 公式、代码高亮、脚注、任务列表、GitHub Alerts、ECharts 与 Mermaid（ELK/Dagre）。
- **高清图表资产直出与零浏览器校验（`0.6.0` 新增）**：支持 Mermaid 源码与 ECharts YAML 契约直接渲染为超分辨率大图（`png` / `webp` / `jpeg` / 矢量 `svg`），支持主题切换、透明底、逻辑尺寸与物理目标像素控制、`im-card`/`hd`/`slide-16x9`/`print-300dpi`/`uhd-4k` 预设及两级默认值兜底，面向 IM 卡片与汇报插图直连场景。
- **同步 + 异步 + 文档预处理 + 图表资产全覆盖**：
  - 同步直出：`POST /api/v1/render/document`（纯 Node 端预处理）、`POST /api/v1/render/pdf`、`POST /api/v1/render/preview-html`、`POST /api/v1/render/docx`、`POST /api/v1/render/mermaid`、`POST /api/v1/render/echarts`；
  - 零浏览器静态校验：`POST /api/v1/validate/mermaid`、`POST /api/v1/validate/echarts`；
  - 主题与字体包资源：`GET /api/v1/themes`、`GET /api/v1/themes/:themeId/css`、`GET /api/v1/themes/:themeId/assets/*`、`GET /api/v1/font-packs/:packId/:packVersion/:faceId/web`；
  - 异步任务：`POST /api/v1/jobs`（`format: "pdf" | "preview-html" | "docx"`）、`GET /api/v1/jobs/:jobId`、SSE `GET /api/v1/jobs/:jobId/events`、`GET /api/v1/jobs/:jobId/artifact`、`DELETE /api/v1/jobs/:jobId`。
- **零依赖默认兜底 + 可插拔端口**：默认内置内存任务存储 + 隔离临时目录（TTL 自动清理/可选阅后即焚），零外部中间件即可启动；同时固化 `JobStore`、`ArtifactStore`、`JobEventBus`、`OutputFormatHandler` 标准扩展端口。
- **零重依赖契约与客户端子路径（`0.8.0+` / `0.9.0` 增强）**：
  - `@tidaltolabs/morphdoc-server/contracts`：导出端点常量（`MORPHDOC_ENDPOINTS`）、错误码、DTO、`ASSET_OUTPUT_FORMATS`/`ASSET_PRESET_IDS`/`MERMAID_LAYOUT_MODES`/`MERMAID_FIT_MODES` 只读白名单、`ASSET_RENDER_PRESETS` 描述表与 `parseServerTimingHeader`；
  - `@tidaltolabs/morphdoc-server/client`：提供 `createMorphdocClient`（含 `getThemeAsset`、`getFontPackWebAsset`、Bearer / X-API-Key 鉴权、`Server-Timing` 解析与抗跨 Chunk `\r\n` 切割的 `subscribeJobEvents` SSE 订阅）。
- **纵深安全边界**：Chromium 进程全断网（DNS 阻断 + 全路由/WebSocket 拦截 + 严格 CSP）、类 vLLM 轻量 API Key 鉴权（默认关闭供内网直连，公网可配）、远程图片按需开启并支持 `*` 与 URL 前缀白名单 + 私网 IP/IPv6/DNS 重绑定防护 + SVG 脚本审查。

---

## Docker 安装与快速启动

### 1. 直接拉取官方多架构镜像（推荐）

官方镜像托管于 GitHub Container Registry（支持 `linux/amd64` 与 `linux/arm64` 原生架构）：

```bash
# 轻量标准版（纯 PDF / HTML，Apache-2.0）
docker pull ghcr.io/tidaltolabs/morphdoc-server:0.9.0
docker pull ghcr.io/tidaltolabs/morphdoc-server:latest

# 全功能版（内置双架构 Pandoc 3.9.0.2，支持 PDF + HTML + DOCX）
docker pull ghcr.io/tidaltolabs/morphdoc-server:0.9.0-full
docker pull ghcr.io/tidaltolabs/morphdoc-server:full
```

### 2. 一键启动无头服务

**内网零鉴权快速体验**（注意 `--shm-size=256m` 为必需推荐参数，防止多图表渲染时容器 `/dev/shm` 默认 64MB 溢出导致 Chromium 崩溃）：

```bash
docker run -d \
  --name morphdoc-server \
  --restart unless-stopped \
  -p 3000:3000 \
  --shm-size=256m \
  -e HOST=0.0.0.0 \
  -e TZ=Asia/Shanghai \
  ghcr.io/tidaltolabs/morphdoc-server:0.9.0-full
```

**公网 / 跨团队生产部署（开启轻量 API Key 鉴权 + 受控远程图片白名单）**：

```bash
docker run -d \
  --name morphdoc-server \
  --restart unless-stopped \
  -p 3000:3000 \
  --shm-size=256m \
  -e HOST=0.0.0.0 \
  -e API_KEYS='["replace-with-strong-key-1","replace-with-strong-key-2"]' \
  -e AUTH_EXEMPT_HEALTH=true \
  -e REMOTE_IMAGE_ENABLED=true \
  -e REMOTE_IMAGE_ALLOWLIST='["https://cdn.example.com/assets/"]' \
  -e PDF_CONCURRENCY=2 \
  -e PDF_MAX_QUEUE=6 \
  ghcr.io/tidaltolabs/morphdoc-server:0.9.0
```

### 3. 使用 Docker Compose 启动

```bash
docker compose -f deploy/compose.yaml up -d
```

如需验证服务就绪并渲染第一份 PDF：

```bash
curl -fsS http://127.0.0.1:3000/health/ready
curl -fsS -X POST http://127.0.0.1:3000/api/v1/render/pdf \
  -H 'Content-Type: application/json' \
  -d '{"markdown":"# Hello MorphDoc\n\n支持 $E=mc^2$ 与中文排版。","theme":"formal-feasibility"}' \
  -o hello.pdf
```

### 4. 本地源码运行（Node.js 22+）

```bash
pnpm install
pnpm run build
pnpm run start
```

---

## 自定义镜像制作指南（增加字体、内置主题等）

官方镜像默认以非 root 用户 `node` 运行，并在 `/etc/fonts/conf.d/65-morphdoc-zh-cn.conf` 配置了思源黑/宋体（Noto CJK）到 `FandolHei`/`FandolSong` 的映射。你可以直接 `FROM` 官方镜像叠加企业字体与私有主题：

```dockerfile
FROM ghcr.io/tidaltolabs/morphdoc-server:0.9.0-full

# 1. 临时切换为 root 安装额外字体并刷新 fontconfig 缓存
USER root

# 复制企业授权字体（.ttf / .otf / .woff2）
COPY ./custom-fonts/*.ttf /usr/local/share/fonts/custom/
COPY ./custom-fonts/*.otf /usr/local/share/fonts/custom/

# 可选：自定义 fontconfig 别名规则（例如绑定方正小标宋/仿宋替代字体族）
COPY ./custom-fonts/90-enterprise-fonts.conf /etc/fonts/conf.d/

RUN chmod -R 644 /usr/local/share/fonts/custom/ \
    && fc-cache -fv

# 2. 内置扩展主题包（每个主题一个独立子目录，目录名与 theme.json 中的 id 一致）
COPY --chown=node:node ./custom-themes /app/themes
ENV LOCAL_THEMES_DIR=/app/themes \
    DEFAULT_THEME_ID=enterprise-custom

# 3. 切回非特权用户运行
USER node
```

<details>
<summary>示例：最小自定义主题目录结构（custom-themes/enterprise-custom/）</summary>

```text
custom-themes/
└── enterprise-custom/
    ├── theme.json
    ├── theme.css
    └── logo.png
```

`theme.json` 示例（必须通过 `@tidaltolabs/markdown-document/config` 的 `themeManifestSchema` 校验）：

```json
{
  "manifestVersion": 1,
  "id": "enterprise-custom",
  "name": "企业标准报告主题",
  "version": "1.0.0",
  "description": "面向企业内部汇报的自定义字体与配色主题",
  "author": "Your Team",
  "license": "Apache-2.0",
  "entry": "theme.css",
  "domPreset": "generic",
  "defaultFontSize": "15px",
  "supportedFeatures": ["code", "table", "echarts", "mermaid"],
  "compatibleProfiles": ["project-report"],
  "bundled": false,
  "pageDefaults": {
    "margins": { "top": "25mm", "right": "20mm", "bottom": "25mm", "left": "20mm" }
  }
}
```

> 若不想重打镜像，也可直接通过宿主机挂载只读卷扩展主题：
> `-v ./custom-themes:/app/themes:ro -e LOCAL_THEMES_DIR=/app/themes`

</details>

---

## 环境变量完整配置指南（Configuration Guide）

### 1. 网络监听、鉴权与跨域

| 变量名 | 默认值 | 取值说明与校验范围 | 使用建议 |
| --- | --- | --- | --- |
| `HOST` | `127.0.0.1` | 绑定 IP | 容器/K8s 内务必显式设为 `0.0.0.0` |
| `PORT` | `3000` | `0 ~ 65535` 整数 | 容器内可保持 `3000` 由宿主端口映射调整 |
| `API_KEY` | 空 | 单个静态 API Key | 适合单密钥快速开启鉴权 |
| `API_KEYS` | 空 | 逗号分隔字符串或 JSON 数组 | 与 `API_KEY` 合并去重，支持零停机多密钥轮换；客户端可通过 `Authorization: Bearer <key>` 或 `X-API-Key: <key>` 传入；同时为空时默认关闭鉴权 |
| `AUTH_EXEMPT_HEALTH` | `true` | `true` / `1` / `yes` / `false` / `0` / `no` | 默认对 `/health`、`/health/live`、`/health/ready` 豁免鉴权，便于 K8s/Docker 健康探针直连 |
| `CORS_ORIGINS` | 空 | `*` 或逗号分隔/JSON 来源数组 | 为空时不注入 CORS 响应头；若需浏览器直连，请按需指定允许域名 |

### 2. Chromium 实例池、并发限流与输入边界

| 变量名 | 默认值 | 取值范围（内置限幅） | 说明 |
| --- | --- | --- | --- |
| `PDF_CONCURRENCY` | `2` | `1 ~ 8` | 同时运行分页/打印的并发浏览器上下文数；单上下文约占 150~300 MiB 内存 |
| `PDF_MAX_QUEUE` | `6` | `0 ~ 64` | 排队等待槽位上限；超出 `PDF_CONCURRENCY + PDF_MAX_QUEUE` 前置返回 `429 QUEUE_FULL`（含 `Retry-After: 5`） |
| `PDF_TIMEOUT_MS` | `120000` | `5000 ~ 300000` ms | 单次文档解析、图片拉取与 Chromium 渲染总超时时间（超时返回 `504`） |
| `MAX_MARKDOWN_BYTES` | `2097152` | `1024 ~ 16777216` bytes | 最大接收 Markdown UTF-8 字节数（默认 2 MiB；HTTP bodyLimit 会在此基础上额外保留最大 15 MiB Base64 图片空间） |
| `CHROMIUM_EXECUTABLE_PATH` | 空 | 绝对路径 | 可选覆写 Chromium 可执行文件位置；镜像内已预装 Playwright Chromium 无需配置 |
| `BROWSER_IDLE_RECYCLE_MS` | `900000` | `10000 ~ 3600000` ms | 无活跃上下文后自动回收关闭闲置 Chromium 进程（默认 15 分钟）；回收后服务进入 `idle` 态，`/health/ready` 保持 `200`，下笔请求自动冷起 |

### 3. 主题与默认版式

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `DEFAULT_THEME_ID` | `formal-feasibility` | 当请求参数与 Markdown Front Matter 均未指定 `theme` 时的默认主题 ID |
| `LOCAL_THEMES_DIR` | 空 | 外部扩展主题根目录（支持挂载只读卷）；目录名与 `theme.json` 的 `id` 冲突内置主题时将被忽略并打印警告 |
| `FONT_PACK_ROOT` | 空 | 受校验字体包根目录（按 `<packId>/<version>/font-pack.json` 组织并校验字节与 SHA-256），匹配字面自动注入 WOFF2 `@font-face` 与 DOCX 嵌入式 TTF |

### 4. 远程图片策略与防 SSRF 配置

| 变量名 | 默认值 | 取值与安全边界 |
| --- | --- | --- |
| `REMOTE_IMAGE_ENABLED` | `false` | 默认关闭服务端外网拉取图片；关闭时仅允许通过请求体 `resources[]` 传 Base64 或安全内联 `data:image/*` URI |
| `REMOTE_IMAGE_ALLOWLIST` | `[]` | 远程图片白名单；支持 `*`（不限前缀，仍受私网 IP 防护约束），或逗号分隔 / JSON URL 前缀数组（按 `origin` + 路径边界精确匹配，防止后缀域名绕过） |
| `REMOTE_IMAGE_ALLOW_PRIVATE_IP` | `false` | 是否允许抓取解析结果属于回环、RFC1918 私网、IPv6 ULA/Link-Local/IPv4-mapped 等非公网地址的 URL；**公网暴露场景严禁开启** |
| `REMOTE_IMAGE_TIMEOUT_MS` | `10000` | `1000 ~ 60000` ms，单张远程图片拉取与最多 3 次重定向的总超时 |

### 5. 异步任务与存储驱动端口

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `JOB_STORE_DRIVER` | `memory` | 异步任务状态存储驱动；当前零依赖内置 `memory`（未来分布式扩展规划见 `ROADMAP.md` `M08`） |
| `ARTIFACT_STORE_DRIVER` | `local-temp` | 渲染产物存储驱动；当前零依赖内置 `local-temp`（未来对象存储扩展规划见 `ROADMAP.md` `M08`） |
| `JOB_TTL_MS` | `900000` | `5000 ~ 86400000` ms，任务记录与成品过期保留时长（也可由每次提交请求的 `ttlMs` 覆盖；到期后后台清扫或请求触发转 `expired` 返回 `410`） |
| `JOB_MAX_RECORDS` | `200` | `10 ~ 10000`，`memory` 驱动最多保留的任务数；满容时自动淘汰最旧终态记录，若仍全为活跃/排队任务则返回 `429` |
| `ARTIFACT_TEMP_DIR` | `<tmpdir>/morphdoc-server-artifacts` | `local-temp` 驱动临时产物存放根目录（容器场景可挂内存盘或独立卷） |
| `ARTIFACT_MAX_TOTAL_BYTES` | `268435456` | `1048576 ~ 4294967296` bytes，临时产物目录总容量上限（默认 256 MiB，超限返回 `507`） |

### 6. 图表资产渲染默认值与像素安全上限（`0.6.0` 新增）

| 变量名 | 默认值 | 取值范围 / 说明 |
| --- | --- | --- |
| `DEFAULT_ASSET_FORMAT` | `png` | 默认输出格式：`png` / `webp` / `jpeg` / `svg` |
| `DEFAULT_ASSET_SCALE` | `2` | 默认超分辨率倍率（`1 ~ 4`） |
| `DEFAULT_ASSET_PADDING` | `16` | 默认画布四周留白（`0 ~ 512` CSS px） |
| `DEFAULT_ASSET_QUALITY` | `92` | `webp` / `jpeg` 默认编码质量（`1 ~ 100`） |
| `DEFAULT_MERMAID_THEME` | `aurora-glass` | Mermaid 默认视觉预设（`aurora-glass` / `midnight-glass` / `editorial` / `print`） |
| `DEFAULT_ECHARTS_THEME` | `document` | ECharts 默认图表主题 |
| `ASSET_MAX_EDGE_PX` | `8192` | 物理输出单边最大像素上限（`256 ~ 16384`） |
| `ASSET_MAX_TOTAL_PIXELS` | `33554432` | 物理输出总像素上限（默认 32MP，`65536 ~ 67108864`） |
| `ASSET_MAX_OUTPUT_BYTES` | `20971520` | 单个资产二进制输出最大字节数（默认 20 MiB） |
| `MAX_ASSET_SOURCE_BYTES` | `524288` | 图表源码（YAML / Mermaid）最大接收字节数（默认 512 KiB） |

---

## HTTP / SSE 接口概览

| 路由 | 方法 | 说明 |
| --- | --- | --- |
| `/health` · `/health/live` · `/health/ready` | `GET` | 存活、就绪与服务状态探针（返回 `browserState`: `cold\|starting\|ready\|idle\|closed`） |
| `/api/v1/capabilities` | `GET` | 返回支持格式、纸张规格、默认 `ExportConfig v4` 与极限配额 |
| `/api/v1/themes` · `/api/v1/themes/:themeId` | `GET` | 列出 15 套官方主题与本地扩展主题 |
| `/api/v1/render/pdf` | `POST` | 同步渲染 PDF 二进制（支持 `exportConfig`、快捷参数与可选 `extraCss`） |
| `/api/v1/render/preview-html` | `POST` | 同步返回独立带 CSP 的分页预览 HTML |
| `/api/v1/render/docx` | `POST` | 同步渲染高保真 DOCX 二进制（需 Pandoc `3.9.0.2`，`-full` 镜像开箱可用；轻量版返回 `503 DOCX_RUNTIME_UNAVAILABLE`） |
| `/api/v1/render/mermaid` | `POST` | 将 Mermaid 源码直接渲染为超分 `png`/`webp`/`jpeg` 或矢量 `svg`（支持主题、预设、透明底与尺寸控制） |
| `/api/v1/render/echarts` | `POST` | 将 ECharts YAML 契约直接渲染为超分 `png`/`webp`/`jpeg` 或矢量 `svg`（支持主题、自动扩高、透明底与尺寸控制） |
| `/api/v1/validate/mermaid` | `POST` | 零浏览器校验 Mermaid 源码、预设与布局策略 |
| `/api/v1/validate/echarts` | `POST` | 零浏览器四阶段校验 ECharts YAML 契约并返回推荐渲染几何规格 |
| `/api/v1/jobs` | `POST` | 提交异步渲染任务（`202` + `jobId`） |
| `/api/v1/jobs/:jobId` | `GET` | 查询任务状态、当前 `stage`、进度百分比与诊断信息 |
| `/api/v1/jobs/:jobId/events` | `GET` | SSE 实时阶段流（`queued` -> `parsing` -> `resolving_assets` -> `rendering_media` -> `paginating` -> `printing` -> `saving_artifact` -> `completed`；支持 `Last-Event-ID` 断点去重续传） |
| `/api/v1/jobs/:jobId/artifact` | `GET` | 下载成品产物（支持 `?consume=true` 阅后即焚，携带 `X-Page-Count`/`X-Body-Page-Count`/`X-Render-Ms`/`X-Blocked-Requests` 响应头） |
| `/api/v1/jobs/:jobId` | `DELETE` | 取消排队/运行中任务或提前清理产物 |

---

## 文档导航

- [开发规约](AGENTS.md)（`CLAUDE.md` 同源软链接）：能力边界、安全红线、版本号规则与门禁
- [路线图](ROADMAP.md)：里程碑与版本号唯一权威（含未来扩展路线 `M07`/`M08`）
- [变更记录](CHANGELOG.md)：对外可感知变更
- [架构规格](docs/architecture/A1-service-architecture.md) · [调研](docs/research/README.md) · [决策](docs/decisions/README.md) · [里程碑](docs/milestones/README.md) · [审查](docs/reviews/README.md)
