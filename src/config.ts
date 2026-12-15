/**
 * 服务端运行时配置解析与边界校验模块。
 * 所有运行参数支持通过环境变量注入，并限制在安全合理的数值区间内。
 */
import { tmpdir } from "node:os";
import { resolve } from "node:path";

export type RemoteImageAllowlist = "*" | readonly string[];

export type AssetOutputFormat = "png" | "webp" | "jpeg" | "svg";

export interface ServiceConfig {
  /** 服务监听地址，默认 127.0.0.1（容器环境显式设为 0.0.0.0） */
  host: string;
  /** 服务监听端口，默认 3000 */
  port: number;
  /** 类 vLLM 轻量 API Key 列表；为空表示不启用接口鉴权 */
  apiKeys: readonly string[];
  /** 健康检查路由（/health*）是否豁免鉴权，默认 true */
  authExemptHealth: boolean;
  /** 允许的 CORS 源（* 或具体源列表），为空时不开启 CORS */
  corsOrigins: readonly string[];
  /** 同时渲染 PDF 的最大浏览器并发数，默认 2 */
  pdfConcurrency: number;
  /** 允许排队的最大等待数，超限直接返回 HTTP 429，默认 6 */
  pdfMaxQueue: number;
  /** 单次渲染超时（毫秒），默认 120000 */
  pdfTimeoutMs: number;
  /** 允许接收的最大 Markdown 正文字节数，默认 2 MiB */
  maxMarkdownBytes: number;
  /** 自定义 Chromium 可执行文件路径 */
  chromiumExecutablePath?: string | undefined;
  /** 浏览器空闲自动回收时间（毫秒），默认 15 分钟 */
  browserIdleRecycleMs: number;
  /** 外部扩展主题目录（可选） */
  localThemesDir?: string | undefined;
  /** 受校验字体包根目录（可选，格式 `<root>/<packId>/<version>/font-pack.json`） */
  fontPackRoot?: string | undefined;
  /** 默认主题 ID，默认 formal-feasibility */
  defaultThemeId: string;
  /** 是否允许服务端在 Node 侧预拉取远程图片（默认 false） */
  remoteImageEnabled: boolean;
  /** 远程图片白名单（"*" 或 URL 前缀数组） */
  remoteImageAllowlist: RemoteImageAllowlist;
  /** 是否允许远程图片指向私网/内网 IP（默认 false，严防 SSRF） */
  remoteImageAllowPrivateIp: boolean;
  /** 单张远程图片拉取超时（毫秒），默认 10000 */
  remoteImageTimeoutMs: number;
  /** 异步任务状态存储驱动（默认 memory） */
  jobStoreDriver: string;
  /** 异步任务产物存储驱动（默认 local-temp） */
  artifactStoreDriver: string;
  /** 异步任务与产物默认保留时长（毫秒，默认 15 分钟） */
  jobTtlMs: number;
  /** 内存中最大保留任务记录数，默认 200 */
  jobMaxRecords: number;
  /** 本地临时产物存放根目录 */
  artifactTempDir: string;
  /** 临时产物目录总字节上限，默认 256 MiB */
  artifactMaxTotalBytes: number;
  /** 图表资产默认输出格式（png | webp | jpeg | svg），默认 png */
  defaultAssetFormat: AssetOutputFormat;
  /** 图表资产默认超分倍率（1 ~ 4），默认 2 */
  defaultAssetScale: number;
  /** 图表资产默认画布外边距（px，0 ~ 512），默认 16 */
  defaultAssetPadding: number;
  /** WebP / JPEG 默认编码质量（1 ~ 100），默认 92 */
  defaultAssetQuality: number;
  /** Mermaid 图表默认视觉预设，默认 aurora-glass */
  defaultMermaidTheme: string;
  /** ECharts 图表默认主题，默认 document */
  defaultEchartsTheme: string;
  /** 图表物理输出单边最大像素上限，默认 8192 */
  assetMaxEdgePx: number;
  /** 图表物理输出总像素上限，默认 33554432 (32MP) */
  assetMaxTotalPixels: number;
  /** 单个图表输出二进制体积上限（字节），默认 20 MiB */
  assetMaxOutputBytes: number;
  /** 允许接收的图表源码（YAML / Mermaid）最大字节数，默认 512 KiB */
  maxAssetSourceBytes: number;
}

function parseIntClamped(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function parseFloatClamped(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number.parseFloat(raw.trim());
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed * 1000) / 1000));
}

function parseAssetFormat(
  raw: string | undefined,
  fallback: AssetOutputFormat
): AssetOutputFormat {
  if (!raw || !raw.trim()) return fallback;
  const lower = raw.trim().toLowerCase();
  if (lower === "png" || lower === "webp" || lower === "jpeg" || lower === "svg") {
    return lower;
  }
  return fallback;
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (!raw || !raw.trim()) return fallback;
  const val = raw.trim().toLowerCase();
  if (val === "true" || val === "1" || val === "yes") return true;
  if (val === "false" || val === "0" || val === "no") return false;
  return fallback;
}

function parseStringList(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed
          .map((item) => (typeof item === "string" ? item.trim() : ""))
          .filter(Boolean);
      }
    } catch {
      // JSON 解析失败时降级为逗号分隔解析
    }
  }
  return trimmed
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 解析远程图片白名单配置（支持 `*`、JSON 数组或逗号分隔 URL 前缀） */
export function parseRemoteImageAllowlist(
  raw: string | undefined
): RemoteImageAllowlist {
  if (!raw || !raw.trim()) return [];
  const trimmed = raw.trim();
  if (trimmed === "*") {
    return "*";
  }
  const items = parseStringList(trimmed);
  if (items.includes("*")) {
    return "*";
  }
  return items;
}

/** 从环境变量加载并校验完整的服务端配置 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServiceConfig {
  const apiKeys = Array.from(
    new Set([
      ...parseStringList(env.API_KEY),
      ...parseStringList(env.API_KEYS)
    ])
  );
  const execPath = env.CHROMIUM_EXECUTABLE_PATH?.trim();
  const localThemes = env.LOCAL_THEMES_DIR?.trim() || env.THEMES_LOCAL_DIR?.trim();
  const fontPackRoot = env.FONT_PACK_ROOT?.trim();
  const tempRoot = env.ARTIFACT_TEMP_DIR?.trim();

  return {
    host: env.HOST?.trim() || "127.0.0.1",
    port: parseIntClamped(env.PORT, 3000, 0, 65535),
    apiKeys,
    authExemptHealth: parseBoolean(env.AUTH_EXEMPT_HEALTH, true),
    corsOrigins: parseStringList(env.CORS_ORIGINS),
    pdfConcurrency: parseIntClamped(env.PDF_CONCURRENCY, 2, 1, 8),
    pdfMaxQueue: parseIntClamped(env.PDF_MAX_QUEUE, 6, 0, 64),
    pdfTimeoutMs: parseIntClamped(env.PDF_TIMEOUT_MS, 120_000, 5_000, 300_000),
    maxMarkdownBytes: parseIntClamped(
      env.MAX_MARKDOWN_BYTES,
      2 * 1024 * 1024,
      1024,
      16 * 1024 * 1024
    ),
    ...(execPath ? { chromiumExecutablePath: execPath } : {}),
    browserIdleRecycleMs: parseIntClamped(
      env.BROWSER_IDLE_RECYCLE_MS,
      15 * 60 * 1000,
      10_000,
      3_600_000
    ),
    ...(localThemes ? { localThemesDir: resolve(localThemes) } : {}),
    ...(fontPackRoot ? { fontPackRoot: resolve(fontPackRoot) } : {}),
    defaultThemeId: env.DEFAULT_THEME_ID?.trim() || "formal-feasibility",
    remoteImageEnabled: parseBoolean(env.REMOTE_IMAGE_ENABLED, false),
    remoteImageAllowlist: parseRemoteImageAllowlist(env.REMOTE_IMAGE_ALLOWLIST),
    remoteImageAllowPrivateIp: parseBoolean(
      env.REMOTE_IMAGE_ALLOW_PRIVATE_IP,
      false
    ),
    remoteImageTimeoutMs: parseIntClamped(
      env.REMOTE_IMAGE_TIMEOUT_MS,
      10_000,
      1_000,
      60_000
    ),
    jobStoreDriver: (env.JOB_STORE_DRIVER?.trim() || "memory").toLowerCase(),
    artifactStoreDriver: (
      env.ARTIFACT_STORE_DRIVER?.trim() || "local-temp"
    ).toLowerCase(),
    jobTtlMs: parseIntClamped(env.JOB_TTL_MS, 15 * 60 * 1000, 5_000, 86_400_000),
    jobMaxRecords: parseIntClamped(env.JOB_MAX_RECORDS, 200, 10, 10_000),
    artifactTempDir: tempRoot
      ? resolve(tempRoot)
      : resolve(tmpdir(), "morphdoc-server-artifacts"),
    artifactMaxTotalBytes: parseIntClamped(
      env.ARTIFACT_MAX_TOTAL_BYTES,
      256 * 1024 * 1024,
      1024 * 1024,
      4 * 1024 * 1024 * 1024
    ),
    defaultAssetFormat: parseAssetFormat(env.DEFAULT_ASSET_FORMAT, "png"),
    defaultAssetScale: parseFloatClamped(env.DEFAULT_ASSET_SCALE, 2, 1, 4),
    defaultAssetPadding: parseIntClamped(env.DEFAULT_ASSET_PADDING, 16, 0, 512),
    defaultAssetQuality: parseIntClamped(env.DEFAULT_ASSET_QUALITY, 92, 1, 100),
    defaultMermaidTheme: env.DEFAULT_MERMAID_THEME?.trim() || "aurora-glass",
    defaultEchartsTheme: env.DEFAULT_ECHARTS_THEME?.trim() || "document",
    assetMaxEdgePx: parseIntClamped(env.ASSET_MAX_EDGE_PX, 8192, 256, 16384),
    assetMaxTotalPixels: parseIntClamped(
      env.ASSET_MAX_TOTAL_PIXELS,
      33_554_432,
      65_536,
      67_108_864
    ),
    assetMaxOutputBytes: parseIntClamped(
      env.ASSET_MAX_OUTPUT_BYTES,
      20 * 1024 * 1024,
      65_536,
      64 * 1024 * 1024
    ),
    maxAssetSourceBytes: parseIntClamped(
      env.MAX_ASSET_SOURCE_BYTES,
      512 * 1024,
      1024,
      4 * 1024 * 1024
    )
  };
}
