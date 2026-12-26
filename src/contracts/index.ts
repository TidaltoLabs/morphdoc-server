/**
 * `@tidaltolabs/morphdoc-server/contracts`
 * 零重依赖 HTTP/SSE 公开契约层（不引入 Fastify、Playwright、DOCX、Zod 等运行时依赖）。
 * 供无头服务端、Node BFF 与前端/Electron 宿主共享端点常量、错误码、DTO 与 `Server-Timing` 解析器。
 */

/** 支持的文档异步/同步渲染输出格式 */
export type DocumentRenderFormat = "pdf" | "preview-html" | "docx";

/** 支持的 HTML 渲染模式（运行时只读白名单） */
export const HTML_RAW_MODES = ["safe", "off"] as const;
/** 支持的 HTML 渲染模式 */
export type HtmlRawMode = (typeof HTML_RAW_MODES)[number];

/** 支持的 `<details>` 折叠块渲染模式（运行时只读白名单） */
export const HTML_DETAILS_MODES = ["native", "expand-all"] as const;
/** 支持的 `<details>` 折叠块渲染模式 */
export type HtmlDetailsMode = (typeof HTML_DETAILS_MODES)[number];

/** 支持的 DOCX HTML 分级混合路由模式（运行时只读白名单） */
export const DOCX_HTML_MODES = ["auto", "snapshot", "raw-text"] as const;
/** 支持的 DOCX HTML 分级混合路由模式 */
export type DocxHtmlMode = (typeof DOCX_HTML_MODES)[number];

/** 支持的独立图表资产输出格式（运行时只读白名单） */
export const ASSET_OUTPUT_FORMATS = ["png", "webp", "jpeg", "svg"] as const;
/** 支持的独立图表资产输出格式 */
export type AssetOutputFormat = (typeof ASSET_OUTPUT_FORMATS)[number];

/** 支持的独立图表渲染预设标识（运行时只读白名单） */
export const ASSET_PRESET_IDS = [
  "im-card",
  "hd",
  "slide-16x9",
  "print-300dpi",
  "uhd-4k"
] as const;
/** 支持的独立图表渲染预设标识 */
export type AssetPresetId = (typeof ASSET_PRESET_IDS)[number];

/** 支持的 Mermaid 布局模式（运行时只读白名单） */
export const MERMAID_LAYOUT_MODES = ["auto", "elk", "dagre"] as const;
/** 支持的 Mermaid 布局模式 */
export type MermaidLayoutMode = (typeof MERMAID_LAYOUT_MODES)[number];

/** 支持的 Mermaid 尺寸适配模式（运行时只读白名单） */
export const MERMAID_FIT_MODES = ["intrinsic", "width", "contain"] as const;
/** 支持的 Mermaid 尺寸适配模式 */
export type MermaidFitMode = (typeof MERMAID_FIT_MODES)[number];

/** 独立图表渲染预设规格 */
export interface AssetPresetSpec {
  id: AssetPresetId;
  label: string;
  description: string;
  width?: number;
  height?: number;
  outputWidth?: number;
  outputHeight?: number;
  scale: number;
  padding: number;
  mermaidFit?: MermaidFitMode;
}

/** 5 档标准图表渲染预设规格与中文描述表（零第三方依赖，作为服务端与宿主前端单一事实源） */
export const ASSET_RENDER_PRESETS: Readonly<Record<AssetPresetId, Readonly<AssetPresetSpec>>> = {
  "im-card": {
    id: "im-card",
    label: "IM 卡片高清图",
    description: "适配飞书/钉钉/企业微信图文卡片的 2x 超分宽度图",
    width: 960,
    scale: 2,
    padding: 16,
    mermaidFit: "width"
  },
  hd: {
    id: "hd",
    label: "1080p 高清图",
    description: "适合网页报告与日常插图的 1920px 档 2x 输出",
    width: 960,
    height: 540,
    scale: 2,
    padding: 16,
    mermaidFit: "contain"
  },
  "slide-16x9": {
    id: "slide-16x9",
    label: "PPT 16:9 宽屏大图",
    description: "等比居中适配幻灯片 1920x1080 画布的 2x 超分图",
    width: 1280,
    height: 720,
    scale: 2,
    padding: 24,
    mermaidFit: "contain"
  },
  "print-300dpi": {
    id: "print-300dpi",
    label: "印刷级 3x 超分图",
    description: "面向出版印刷与 Word/PDF 嵌入的高密度 3x 超分图",
    width: 1200,
    scale: 3,
    padding: 20,
    mermaidFit: "intrinsic"
  },
  "uhd-4k": {
    id: "uhd-4k",
    label: "4K 超清大图",
    description: "3840x2160 4K 分辨率物理输出",
    width: 1280,
    height: 720,
    scale: 3,
    padding: 24,
    mermaidFit: "contain"
  }
};

/** 异步渲染任务状态 */
export type RenderJobStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "expired";

/** 全部标准公开 HTTP 端点路径常量 */
export const MORPHDOC_ENDPOINTS = {
  health: "/health",
  healthLive: "/health/live",
  healthReady: "/health/ready",
  capabilities: "/api/v1/capabilities",
  themes: "/api/v1/themes",
  themeDetail: (themeId: string) => `/api/v1/themes/${encodeURIComponent(themeId)}`,
  themeCss: (themeId: string) => `/api/v1/themes/${encodeURIComponent(themeId)}/css`,
  themeAsset: (themeId: string, assetPath: string) =>
    `/api/v1/themes/${encodeURIComponent(themeId)}/assets/${assetPath
      .replace(/^\/+/u, "")
      .split("/")
      .map((s) => encodeURIComponent(s))
      .join("/")}`,
  fontPackWeb: (packId: string, packVersion: string, faceId: string) =>
    `/api/v1/font-packs/${encodeURIComponent(packId)}/${encodeURIComponent(packVersion)}/${encodeURIComponent(faceId)}/web`,
  renderDocument: "/api/v1/render/document",
  validateMermaid: "/api/v1/validate/mermaid",
  validateECharts: "/api/v1/validate/echarts",
  renderMermaid: "/api/v1/render/mermaid",
  renderECharts: "/api/v1/render/echarts",
  renderPdf: "/api/v1/render/pdf",
  renderDocx: "/api/v1/render/docx",
  renderPreviewHtml: "/api/v1/render/preview-html",
  jobs: "/api/v1/jobs",
  jobDetail: (jobId: string) => `/api/v1/jobs/${encodeURIComponent(jobId)}`,
  jobEvents: (jobId: string) => `/api/v1/jobs/${encodeURIComponent(jobId)}/events`,
  jobArtifact: (jobId: string) => `/api/v1/jobs/${encodeURIComponent(jobId)}/artifact`
} as const;

/** 统一错误码常量 */
export const MORPHDOC_ERROR_CODES = {
  VALIDATION_ERROR: "VALIDATION_ERROR",
  BAD_REQUEST: "BAD_REQUEST",
  UNAUTHORIZED: "UNAUTHORIZED",
  FORBIDDEN: "FORBIDDEN",
  NOT_FOUND: "NOT_FOUND",
  THEME_NOT_FOUND: "THEME_NOT_FOUND",
  FONT_PACK_ASSET_NOT_FOUND: "FONT_PACK_ASSET_NOT_FOUND",
  JOB_NOT_FOUND: "JOB_NOT_FOUND",
  ARTIFACT_NOT_READY: "ARTIFACT_NOT_READY",
  ARTIFACT_GONE: "ARTIFACT_GONE",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
  QUEUE_FULL: "QUEUE_FULL",
  DOCX_RUNTIME_UNAVAILABLE: "DOCX_RUNTIME_UNAVAILABLE",
  DOCX_RUNTIME_NOT_FOUND: "DOCX_RUNTIME_NOT_FOUND",
  RENDER_TIMEOUT: "RENDER_TIMEOUT",
  DOCX_RENDER_TIMEOUT: "DOCX_RENDER_TIMEOUT",
  ARTIFACT_CAPACITY_EXCEEDED: "ARTIFACT_CAPACITY_EXCEEDED",
  INTERNAL_ERROR: "INTERNAL_ERROR"
} as const;

export type MorphdocErrorCode = (typeof MORPHDOC_ERROR_CODES)[keyof typeof MORPHDOC_ERROR_CODES] | (string & {});

/** 统一 HTTP JSON 错误响应载荷 */
export interface MorphdocErrorPayload {
  code: number;
  error: MorphdocErrorCode;
  message: string;
  details?: string[] | undefined;
  capability?: unknown;
}

/** 主题摘要 DTO */
export interface ThemeSummaryDto {
  id: string;
  name: string;
  version: string;
  description: string;
  category: string;
  compatibleProfiles: string[];
  pageDefaults?: Record<string, unknown> | undefined;
  defaultCover: boolean;
  bundled: boolean;
  source: "bundled" | "local";
}

/** 健康检查响应 DTO */
export interface HealthResponseDto {
  status: string;
  service: string;
  version: string;
  browserState: string;
  browserReady: boolean;
  gate: Record<string, unknown>;
  themesCount: number;
  formats: Record<string, unknown>;
  asyncJobs: {
    jobStoreDriver: string;
    artifactStoreDriver: string;
    activeOrRetainedJobs: number;
  };
}

/** 能力探针响应 DTO */
export interface CapabilitiesResponseDto {
  service: string;
  exportConfigVersion: number;
  defaultExportConfig: Record<string, unknown>;
  supportedPaperFormats: string[];
  formats: Record<string, unknown>;
  docx: Record<string, unknown>;
  html?: {
    rawModes: HtmlRawMode[];
    detailsModes: HtmlDetailsMode[];
    docxHtmlModes: DocxHtmlMode[];
  } | undefined;
  assets: Record<string, unknown>;
  themesCount: number;
  authEnabled: boolean;
  limits: {
    maxMarkdownBytes: number;
    pdfConcurrency: number;
    pdfMaxQueue: number;
    pdfTimeoutMs: number;
    remoteImageEnabled: boolean;
  };
}

/** 上传图片素材 DTO */
export interface UploadedResourceDto {
  path: string;
  contentType?: string | undefined;
  data: string;
}

/** 文档基础渲染请求 DTO（`POST /api/v1/render/document`） */
export interface RenderDocumentRequestDto {
  markdown: string;
  language?: string | undefined;
  resources?: UploadedResourceDto[] | undefined;
  includeCover?: boolean | undefined;
  breaks?: boolean | undefined;
  enableBlockStyler?: boolean | undefined;
  rawHtml?: HtmlRawMode | undefined;
  detailsMode?: HtmlDetailsMode | undefined;
}

/** PDF / DOCX / 预览 HTML 通用渲染请求 DTO */
export interface RenderExportRequestDto extends RenderDocumentRequestDto {
  fileName?: string | undefined;
  themeId?: string | undefined;
  exportConfig?: Record<string, unknown> | undefined;
  echartsAutoPolish?: boolean | undefined;
  mermaidAutoFallback?: boolean | undefined;
  extraCss?: string | undefined;
  htmlMode?: DocxHtmlMode | undefined;
  [key: string]: unknown;
}

/** 创建异步任务请求 DTO（`POST /api/v1/jobs`） */
export interface CreateRenderJobRequestDto extends RenderExportRequestDto {
  format?: DocumentRenderFormat | undefined;
  consumeOnce?: boolean | undefined;
  ttlMs?: number | undefined;
}

/** 异步任务产物摘要 DTO */
export interface JobArtifactSummaryDto {
  fileName: string;
  contentType: string;
  sizeBytes: number;
  pageCount: number;
  bodyPageCount: number;
  themeId: string;
  renderMs: number;
  blockedRequests: number;
  echartsErrors: string[];
  mermaidErrors: string[];
}

/** 异步任务记录 DTO */
export interface RenderJobRecordDto {
  jobId: string;
  format: string;
  status: RenderJobStatus;
  stage: string;
  progress: number;
  message: string;
  queuePosition?: number | undefined;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  startedAt?: string | undefined;
  finishedAt?: string | undefined;
  consumeOnce: boolean;
  warnings: string[];
  diagnosticsCount: number;
  timings?: Record<string, number> | undefined;
  artifact?: JobArtifactSummaryDto | undefined;
  error?: { code: string; message: string } | undefined;
}

/** 异步任务 SSE 进度事件 DTO */
export interface JobProgressEventDto {
  seq: number;
  jobId: string;
  status: RenderJobStatus;
  stage: string;
  progress: number;
  message: string;
  queuePosition?: number | undefined;
  timestamp: string;
}

/** HTML/CSS 安全清洗与规整诊断 DTO（已脱敏，不含敏感原文） */
export interface HtmlDiagnosticDto {
  code: string;
  severity: "info" | "warning" | "error";
  message: string;
  scopeId?: string | undefined;
  property?: string | undefined;
  tag?: string | undefined;
}

/** HTML/CSS 安全清洗诊断脱敏汇总计数 DTO */
export interface HtmlDiagnosticSummaryDto {
  total: number;
  blockedTotal: number;
  categories: {
    blockedTags: number;
    blockedEventAttrs: number;
    blockedUrls: number;
    blockedCss: number;
    otherBlocked: number;
  };
  byCode: Record<string, number>;
}

/** 预览 HTML 同步响应 DTO */
export interface PreviewHtmlResponseDto {
  html: string;
  pageCount: number;
  bodyPageCount: number;
  themeId: string;
  renderMs: number;
  blockedRequests: number;
  warnings: string[];
  diagnostics: unknown[];
  htmlDiagnostics?: HtmlDiagnosticDto[] | undefined;
  htmlDiagnosticsSummary?: HtmlDiagnosticSummaryDto | undefined;
  echartsErrors: string[];
  mermaidErrors: string[];
  timings: Record<string, number>;
}

/** Mermaid 校验请求 DTO */
export interface MermaidValidateRequestDto {
  code: string;
  theme?: string | undefined;
  layout?: MermaidLayoutMode | undefined;
}

/** Mermaid 校验响应 DTO */
export interface MermaidValidationResponseDto {
  valid: boolean;
  diagramType?: string | undefined;
  theme?: string | undefined;
  layout?: string | undefined;
  error?: string | undefined;
}

/** ECharts 校验请求 DTO */
export interface EChartsValidateRequestDto {
  yaml: string;
  theme?: string | undefined;
  width?: number | undefined;
  height?: number | undefined;
  outputWidth?: number | undefined;
  outputHeight?: number | undefined;
  scale?: number | undefined;
  padding?: number | undefined;
  autoExpand?: boolean | undefined;
}

/** ECharts 校验响应 DTO */
export interface EChartsValidationResponseDto {
  valid: boolean;
  theme?: string | undefined;
  seriesTypes: string[];
  recommendedGeometry?: Record<string, unknown> | undefined;
  code?: string | undefined;
  error?: string | undefined;
}

/** 独立图表通用渲染选项 */
export interface CommonAssetRenderOptionsDto {
  format?: AssetOutputFormat | undefined;
  preset?: AssetPresetId | undefined;
  width?: number | undefined;
  height?: number | undefined;
  outputWidth?: number | undefined;
  outputHeight?: number | undefined;
  scale?: number | undefined;
  padding?: number | undefined;
  background?: string | undefined;
  quality?: number | undefined;
  fileName?: string | undefined;
}

/** Mermaid 单图渲染请求 DTO */
export interface MermaidRenderRequestDto extends CommonAssetRenderOptionsDto {
  code: string;
  theme?: string | undefined;
  layout?: MermaidLayoutMode | undefined;
  fit?: MermaidFitMode | undefined;
  minWidth?: number | undefined;
  fontFamily?: string | undefined;
  fontSize?: string | undefined;
}

/** ECharts 单图渲染请求 DTO */
export interface EChartsRenderRequestDto extends CommonAssetRenderOptionsDto {
  yaml: string;
  theme?: string | undefined;
  autoExpand?: boolean | undefined;
  layoutMode?: "card" | "expanded" | undefined;
}

/** `Server-Timing` 响应头解析项 */
export interface ServerTimingEntry {
  name: string;
  durationMs: number;
}

/**
 * 解析标准 HTTP `Server-Timing` 响应头为有序耗时条目。
 */
export function parseServerTimingHeader(headerValue: string | null | undefined): ServerTimingEntry[] {
  if (!headerValue) {
    return [];
  }
  const entries: ServerTimingEntry[] = [];
  for (const part of headerValue.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const segments = trimmed.split(";").map((s) => s.trim());
    const name = segments[0];
    if (!name) continue;
    let durationMs = 0;
    for (let i = 1; i < segments.length; i += 1) {
      const seg = segments[i]!;
      const durMatch = /^dur=([+-]?\d+(?:\.\d+)?)$/iu.exec(seg);
      if (durMatch) {
        const parsed = Number(durMatch[1]);
        if (Number.isFinite(parsed)) {
          durationMs = parsed;
        }
      }
    }
    entries.push({ name, durationMs });
  }
  return entries;
}
