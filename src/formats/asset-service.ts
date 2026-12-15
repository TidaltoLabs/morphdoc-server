/**
 * 独立图表资产渲染与零浏览器校验服务（AssetService）：
 * - 消费 `@tidaltolabs/markdown-mermaid@0.6.0` 与 `@tidaltolabs/markdown-echarts@0.6.0` 底层基元；
 * - 提供同步高清超分图直出（PNG / WebP / JPEG / SVG）与零浏览器静态校验；
 * - 实现“环境变量全局默认 -> 场景预设 -> 请求覆盖”三级参数归一化与防 OOM 像素/体积硬上限。
 */
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  EChartsFenceError,
  describeEChartsThemes,
  deriveThemeStats,
  parseEChartsFence,
  planStandaloneEChartsGeometry,
  resolveThemeReference,
  type EChartsThemeMetadata,
  type NormalizedEChartsFenceSpec
} from "@tidaltolabs/markdown-echarts";
import {
  assertKnownMermaidPreset,
  detectMermaidDiagramType,
  listMermaidPresetMetadata,
  resolveMermaidLayout,
  validateMermaidSource,
  type MermaidDiagramType,
  type MermaidFitMode,
  type MermaidLayout,
  type MermaidPresetMetadata
} from "@tidaltolabs/markdown-mermaid";
import type { AssetOutputFormat, ServiceConfig } from "../config.js";
import type {
  BrowserAssetRenderResult,
  EChartsAssetRenderInput,
  MermaidAssetRenderInput
} from "./asset-types.js";
import type { BrowserPool } from "../runtime/browser-pool.js";
import type { ConcurrencyGate } from "../runtime/concurrency-gate.js";
import {
  InvalidRenderParamsError,
  PayloadTooLargeError,
  RenderTimeoutError
} from "./render-service.js";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const UNSAFE_COLOR_PATTERN = /[<>"';()\\]/u;

export type AssetPresetId = "im-card" | "hd" | "slide-16x9" | "print-300dpi" | "uhd-4k";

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

export const ASSET_RENDER_PRESETS: Record<AssetPresetId, AssetPresetSpec> = {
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

const assetFormatSchema = z.enum(["png", "webp", "jpeg", "svg"]);
const assetPresetSchema = z.enum(["im-card", "hd", "slide-16x9", "print-300dpi", "uhd-4k"]);
const mermaidLayoutInputSchema = z.enum(["auto", "elk", "dagre"]);
const mermaidFitSchema = z.enum(["intrinsic", "width", "contain"]);

const commonAssetSpecShape = {
  format: assetFormatSchema.optional(),
  preset: assetPresetSchema.optional(),
  width: z.number().finite().min(64).max(8192).optional(),
  height: z.number().finite().min(64).max(8192).optional(),
  outputWidth: z.number().finite().min(64).max(16384).optional(),
  outputHeight: z.number().finite().min(64).max(16384).optional(),
  scale: z.number().finite().min(1).max(4).optional(),
  padding: z.number().finite().min(0).max(512).optional(),
  background: z.string().trim().min(1).max(64).optional(),
  quality: z.number().int().min(1).max(100).optional(),
  fileName: z.string().trim().max(240).optional()
};

export const mermaidRenderRequestSchema = z.object({
  code: z.string().min(1, "code 不能为空"),
  theme: z.string().trim().min(1).max(64).optional(),
  layout: mermaidLayoutInputSchema.optional(),
  fit: mermaidFitSchema.optional(),
  minWidth: z.number().finite().min(64).max(4800).optional(),
  fontFamily: z.string().trim().min(1).max(256).optional(),
  fontSize: z.string().trim().min(1).max(32).optional(),
  ...commonAssetSpecShape
});

export const echartsRenderRequestSchema = z.object({
  yaml: z.string().min(1, "yaml 不能为空"),
  theme: z.string().trim().min(1).max(64).optional(),
  autoExpand: z.boolean().optional(),
  layoutMode: z.enum(["card", "expanded"]).optional(),
  ...commonAssetSpecShape
});

export const mermaidValidateRequestSchema = z.object({
  code: z.string(),
  theme: z.string().trim().min(1).max(64).optional(),
  layout: mermaidLayoutInputSchema.optional()
});

export const echartsValidateRequestSchema = z.object({
  yaml: z.string(),
  theme: z.string().trim().min(1).max(64).optional(),
  width: z.number().finite().min(64).max(8192).optional(),
  height: z.number().finite().min(64).max(8192).optional(),
  outputWidth: z.number().finite().min(64).max(16384).optional(),
  outputHeight: z.number().finite().min(64).max(16384).optional(),
  scale: z.number().finite().min(1).max(4).optional(),
  padding: z.number().finite().min(0).max(512).optional(),
  autoExpand: z.boolean().optional()
});

export interface AssetRenderArtifact {
  kind: "mermaid" | "echarts";
  format: AssetOutputFormat;
  contentType: string;
  fileName: string;
  data: Buffer;
  width: number;
  height: number;
  scale: number;
  theme: string;
  background: string;
  layoutUsed?: MermaidLayout | undefined;
  renderMs: number;
  blockedRequests: number;
  timings: Record<string, number>;
}

export interface MermaidValidationResponse {
  valid: boolean;
  diagramType: MermaidDiagramType;
  theme: string;
  layout: MermaidLayout;
  error?: string | undefined;
}

export interface EChartsValidationResponse {
  valid: boolean;
  theme?: string | undefined;
  seriesTypes: string[];
  recommendedGeometry?: {
    logicalWidth: number;
    logicalHeight: number;
    padding: number;
    canvasWidth: number;
    canvasHeight: number;
    scale: number;
    outputWidth: number;
    outputHeight: number;
    expanded: boolean;
  } | undefined;
  code?: string | undefined;
  error?: string | undefined;
}

export interface AssetCapabilitiesSnapshot {
  formats: readonly AssetOutputFormat[];
  presets: readonly AssetPresetSpec[];
  defaults: {
    format: AssetOutputFormat;
    scale: number;
    padding: number;
    quality: number;
    mermaidTheme: string;
    echartsTheme: string;
  };
  limits: {
    maxSourceBytes: number;
    maxEdgePx: number;
    maxTotalPixels: number;
    maxOutputBytes: number;
    scaleRange: readonly [number, number];
  };
  mermaidThemes: readonly MermaidPresetMetadata[];
  echartsThemes: readonly EChartsThemeMetadata[];
}

export interface AssetServiceDependencies {
  config: ServiceConfig;
  gate: ConcurrencyGate;
  pool: BrowserPool;
}

const ASSET_CONTENT_TYPES: Record<AssetOutputFormat, string> = {
  png: "image/png",
  webp: "image/webp",
  jpeg: "image/jpeg",
  svg: "image/svg+xml; charset=utf-8"
};

function sanitizeAssetFileName(
  preferred: string | undefined,
  fallbackBase: string,
  ext: AssetOutputFormat
): string {
  const raw = (preferred || fallbackBase)
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")
    .replace(/\.(?:png|webp|jpe?g|svg|ya?ml|mmd|mermaid)$/i, "")
    .replace(/[.\s]+$/g, "");
  return `${raw || fallbackBase}.${ext}`;
}

function normalizeBackgroundColor(
  requested: string | undefined,
  themeDefaultBg: string,
  format: AssetOutputFormat
): string {
  const candidate = requested?.trim() || themeDefaultBg || "#ffffff";
  if (UNSAFE_COLOR_PATTERN.test(candidate)) {
    throw new InvalidRenderParamsError("background 包含非法字符");
  }
  if (format === "jpeg" && candidate.toLowerCase() === "transparent") {
    return themeDefaultBg === "transparent" ? "#ffffff" : themeDefaultBg;
  }
  return candidate;
}

function precheckPhysicalLimits(
  limits: { maxEdgePx: number; maxTotalPixels: number },
  outputWidth: number | undefined,
  outputHeight: number | undefined
): void {
  if (outputWidth !== undefined && outputWidth > limits.maxEdgePx) {
    throw new InvalidRenderParamsError(
      `outputWidth（${outputWidth}px）超过单边最大像素上限 ${limits.maxEdgePx}px`
    );
  }
  if (outputHeight !== undefined && outputHeight > limits.maxEdgePx) {
    throw new InvalidRenderParamsError(
      `outputHeight（${outputHeight}px）超过单边最大像素上限 ${limits.maxEdgePx}px`
    );
  }
  if (
    outputWidth !== undefined &&
    outputHeight !== undefined &&
    outputWidth * outputHeight > limits.maxTotalPixels
  ) {
    throw new InvalidRenderParamsError(
      `目标像素面积（${outputWidth * outputHeight}）超过上限 ${limits.maxTotalPixels}`
    );
  }
}

function validateBinaryOutput(
  data: Buffer,
  format: AssetOutputFormat,
  limits: { maxEdgePx: number; maxTotalPixels: number; maxOutputBytes: number }
): { actualWidth?: number; actualHeight?: number } {
  if (data.byteLength === 0) {
    throw new Error("图表资产输出为空");
  }
  if (data.byteLength > limits.maxOutputBytes) {
    throw new InvalidRenderParamsError(
      `输出产物大小（${data.byteLength} 字节）超过限制（${limits.maxOutputBytes} 字节）`
    );
  }
  if (format === "png") {
    if (
      data.byteLength < 24 ||
      PNG_SIGNATURE.some((b, idx) => data[idx] !== b) ||
      data.subarray(12, 16).toString("ascii") !== "IHDR"
    ) {
      throw new Error("Chromium 生成的产物未通过 PNG 魔数校验");
    }
    const width = data.readUInt32BE(16);
    const height = data.readUInt32BE(20);
    if (
      width < 1 ||
      height < 1 ||
      width > limits.maxEdgePx ||
      height > limits.maxEdgePx ||
      width * height > limits.maxTotalPixels
    ) {
      throw new InvalidRenderParamsError(
        `PNG 实际分辨率（${width}x${height}）超过服务像素上限`
      );
    }
    return { actualWidth: width, actualHeight: height };
  }
  if (format === "webp") {
    if (
      data.byteLength < 12 ||
      data.subarray(0, 4).toString("ascii") !== "RIFF" ||
      data.subarray(8, 12).toString("ascii") !== "WEBP"
    ) {
      throw new Error("Chromium 生成的产物未通过 WebP 魔数校验");
    }
    return {};
  }
  if (format === "jpeg") {
    if (data.byteLength < 3 || data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff) {
      throw new Error("Chromium 生成的产物未通过 JPEG 魔数校验");
    }
    return {};
  }
  const head = data.subarray(0, Math.min(data.byteLength, 1024)).toString("utf-8").toLowerCase();
  if (!head.includes("<svg")) {
    throw new Error("SVG 渲染结果缺少 <svg 根标签");
  }
  return {};
}

function collectSeriesTypes(spec: NormalizedEChartsFenceSpec): string[] {
  const rawSeries = spec.option.series;
  if (!Array.isArray(rawSeries)) return [];
  const types = new Set<string>();
  for (const item of rawSeries) {
    if (item && typeof item === "object" && typeof (item as { type?: unknown }).type === "string") {
      types.add((item as { type: string }).type);
    }
  }
  return Array.from(types);
}

export class AssetService {
  constructor(private readonly deps: AssetServiceDependencies) {}

  /** 返回图表资产渲染与校验能力元数据（供 /api/v1/capabilities 消费） */
  getCapabilities(): AssetCapabilitiesSnapshot {
    const { config } = this.deps;
    return {
      formats: ["png", "webp", "jpeg", "svg"],
      presets: Object.values(ASSET_RENDER_PRESETS),
      defaults: {
        format: config.defaultAssetFormat,
        scale: config.defaultAssetScale,
        padding: config.defaultAssetPadding,
        quality: config.defaultAssetQuality,
        mermaidTheme: config.defaultMermaidTheme,
        echartsTheme: config.defaultEchartsTheme
      },
      limits: {
        maxSourceBytes: config.maxAssetSourceBytes,
        maxEdgePx: config.assetMaxEdgePx,
        maxTotalPixels: config.assetMaxTotalPixels,
        maxOutputBytes: config.assetMaxOutputBytes,
        scaleRange: [1, 4]
      },
      mermaidThemes: listMermaidPresetMetadata(),
      echartsThemes: describeEChartsThemes()
    };
  }

  /** 零浏览器静态校验 Mermaid 源码、主题与布局 */
  validateMermaid(rawInput: unknown): MermaidValidationResponse {
    const req = mermaidValidateRequestSchema.parse(rawInput ?? {});
    const bytes = Buffer.byteLength(req.code, "utf8");
    if (bytes > this.deps.config.maxAssetSourceBytes) {
      throw new PayloadTooLargeError(bytes, this.deps.config.maxAssetSourceBytes);
    }
    const theme = req.theme ?? this.deps.config.defaultMermaidTheme;
    const preferredLayout =
      req.layout === undefined || req.layout === "auto" ? undefined : req.layout;
    const diagramType = detectMermaidDiagramType(req.code);
    const layout = resolveMermaidLayout(req.code, preferredLayout);

    try {
      assertKnownMermaidPreset(theme);
    } catch (err) {
      return {
        valid: false,
        diagramType,
        theme,
        layout,
        error: err instanceof Error ? err.message : "未知 Mermaid 主题预设"
      };
    }

    const check = validateMermaidSource(req.code);
    return {
      valid: check.ok,
      diagramType: check.diagramType,
      theme,
      layout,
      ...(check.error ? { error: check.error } : {})
    };
  }

  /** 零浏览器静态校验 ECharts YAML 契约并计算推荐渲染几何 */
  validateECharts(rawInput: unknown): EChartsValidationResponse {
    const req = echartsValidateRequestSchema.parse(rawInput ?? {});
    const bytes = Buffer.byteLength(req.yaml, "utf8");
    if (bytes > this.deps.config.maxAssetSourceBytes) {
      throw new PayloadTooLargeError(bytes, this.deps.config.maxAssetSourceBytes);
    }
    try {
      const spec = parseEChartsFence(req.yaml);
      const resolvedTheme = req.theme
        ? resolveThemeReference(req.theme)
        : spec.theme === "document"
          ? this.deps.config.defaultEchartsTheme
          : spec.theme;
      const stats = deriveThemeStats(spec.option);
      const geometry = planStandaloneEChartsGeometry(
        stats,
        {
          width: req.width,
          height: req.height,
          outputWidth: req.outputWidth,
          outputHeight: req.outputHeight,
          scale: req.scale ?? (req.outputWidth || req.outputHeight ? undefined : this.deps.config.defaultAssetScale),
          padding: req.padding ?? this.deps.config.defaultAssetPadding,
          autoExpand: req.autoExpand ?? true
        },
        {
          maxEdgePx: this.deps.config.assetMaxEdgePx,
          maxTotalPixels: this.deps.config.assetMaxTotalPixels
        }
      );
      return {
        valid: true,
        theme: resolvedTheme,
        seriesTypes: collectSeriesTypes(spec),
        recommendedGeometry: geometry
      };
    } catch (err) {
      if (err instanceof EChartsFenceError) {
        return {
          valid: false,
          seriesTypes: [],
          code: err.code,
          error: err.message
        };
      }
      return {
        valid: false,
        seriesTypes: [],
        code: "INVALID_SPEC",
        error: err instanceof Error ? err.message : "ECharts YAML 校验失败"
      };
    }
  }

  /** 将 Mermaid 源码同步渲染为高清超分图像或矢量 SVG */
  async renderMermaid(
    rawInput: unknown,
    baseOrigin: string,
    outerSignal?: AbortSignal
  ): Promise<AssetRenderArtifact> {
    const req = mermaidRenderRequestSchema.parse(rawInput ?? {});
    const bytes = Buffer.byteLength(req.code, "utf8");
    if (bytes > this.deps.config.maxAssetSourceBytes) {
      throw new PayloadTooLargeError(bytes, this.deps.config.maxAssetSourceBytes);
    }

    const theme = req.theme ?? this.deps.config.defaultMermaidTheme;
    try {
      assertKnownMermaidPreset(theme);
    } catch (err) {
      throw new InvalidRenderParamsError(
        err instanceof Error ? err.message : "未知 Mermaid 主题预设",
        { cause: err }
      );
    }

    const sourceCheck = validateMermaidSource(req.code);
    if (!sourceCheck.ok) {
      throw new InvalidRenderParamsError(sourceCheck.error || "Mermaid 源码未通过安全校验");
    }

    const format = req.format ?? this.deps.config.defaultAssetFormat;
    const preset = req.preset ? ASSET_RENDER_PRESETS[req.preset] : undefined;
    const hasOutDim = req.outputWidth !== undefined || req.outputHeight !== undefined;
    const width = req.width ?? (hasOutDim ? undefined : preset?.width);
    const height = req.height ?? (hasOutDim ? undefined : preset?.height);
    const scale =
      req.scale ??
      (hasOutDim ? undefined : (preset?.scale ?? this.deps.config.defaultAssetScale));
    const padding = req.padding ?? preset?.padding ?? this.deps.config.defaultAssetPadding;
    const fit = req.fit ?? (hasOutDim ? undefined : preset?.mermaidFit);
    const quality = req.quality ?? this.deps.config.defaultAssetQuality;

    precheckPhysicalLimits(
      {
        maxEdgePx: this.deps.config.assetMaxEdgePx,
        maxTotalPixels: this.deps.config.assetMaxTotalPixels
      },
      req.outputWidth,
      req.outputHeight
    );

    const meta = listMermaidPresetMetadata().find((m) => m.name === theme);
    const background = normalizeBackgroundColor(
      req.background,
      meta?.defaultBackground ?? "#ffffff",
      format
    );

    const browserInput: MermaidAssetRenderInput = {
      code: req.code,
      theme,
      layout: req.layout === undefined || req.layout === "auto" ? undefined : req.layout,
      fontFamily: req.fontFamily,
      fontSize: req.fontSize,
      background,
      geometryInput: {
        width,
        height,
        outputWidth: req.outputWidth,
        outputHeight: req.outputHeight,
        scale,
        padding,
        fit,
        minWidth: req.minWidth
      },
      limits: {
        maxEdgePx: this.deps.config.assetMaxEdgePx,
        maxTotalPixels: this.deps.config.assetMaxTotalPixels,
        minScale: 1,
        maxScale: 4
      }
    };

    const fileName = sanitizeAssetFileName(req.fileName, "mermaid-diagram", format);
    return this.executeBrowserAssetRender(
      "mermaid",
      format,
      quality,
      fileName,
      baseOrigin,
      outerSignal,
      async (page) =>
        page.evaluate<BrowserAssetRenderResult, unknown>(async (payload) => {
          const api = (
            globalThis as unknown as {
              __MORPHDOC_RENDER_ASSET__: {
                renderMermaid(p: unknown): Promise<BrowserAssetRenderResult>;
              };
            }
          ).__MORPHDOC_RENDER_ASSET__;
          return api.renderMermaid(payload);
        }, browserInput as unknown)
    );
  }

  /** 将 ECharts YAML 契约同步渲染为高清超分图像或矢量 SVG */
  async renderECharts(
    rawInput: unknown,
    baseOrigin: string,
    outerSignal?: AbortSignal
  ): Promise<AssetRenderArtifact> {
    const req = echartsRenderRequestSchema.parse(rawInput ?? {});
    const bytes = Buffer.byteLength(req.yaml, "utf8");
    if (bytes > this.deps.config.maxAssetSourceBytes) {
      throw new PayloadTooLargeError(bytes, this.deps.config.maxAssetSourceBytes);
    }

    let spec: NormalizedEChartsFenceSpec;
    let resolvedTheme: string;
    try {
      spec = parseEChartsFence(req.yaml);
      resolvedTheme = req.theme
        ? resolveThemeReference(req.theme)
        : spec.theme === "document"
          ? this.deps.config.defaultEchartsTheme
          : spec.theme;
    } catch (err) {
      throw new InvalidRenderParamsError(
        err instanceof Error ? err.message : "ECharts YAML 校验失败",
        { cause: err }
      );
    }

    const format = req.format ?? this.deps.config.defaultAssetFormat;
    const preset = req.preset ? ASSET_RENDER_PRESETS[req.preset] : undefined;
    const hasOutDim = req.outputWidth !== undefined || req.outputHeight !== undefined;
    const width = req.width ?? (hasOutDim ? undefined : preset?.width);
    const height = req.height ?? (hasOutDim ? undefined : preset?.height);
    const scale =
      req.scale ??
      (hasOutDim ? undefined : (preset?.scale ?? this.deps.config.defaultAssetScale));
    const padding = req.padding ?? preset?.padding ?? this.deps.config.defaultAssetPadding;
    const quality = req.quality ?? this.deps.config.defaultAssetQuality;
    const autoExpand = req.autoExpand ?? true;

    precheckPhysicalLimits(
      {
        maxEdgePx: this.deps.config.assetMaxEdgePx,
        maxTotalPixels: this.deps.config.assetMaxTotalPixels
      },
      req.outputWidth,
      req.outputHeight
    );

    // Node 侧预先执行一次几何规划，提前拦截非法或超限物理像素
    try {
      const stats = deriveThemeStats(spec.option);
      planStandaloneEChartsGeometry(
        stats,
        {
          width,
          height,
          outputWidth: req.outputWidth,
          outputHeight: req.outputHeight,
          scale,
          padding,
          autoExpand
        },
        {
          maxEdgePx: this.deps.config.assetMaxEdgePx,
          maxTotalPixels: this.deps.config.assetMaxTotalPixels
        }
      );
    } catch (err) {
      throw new InvalidRenderParamsError(
        err instanceof Error ? err.message : "ECharts 尺寸参数无效",
        { cause: err }
      );
    }

    const themeMeta = describeEChartsThemes().find((t) => t.name === resolvedTheme);
    const background = normalizeBackgroundColor(
      req.background,
      themeMeta?.defaultBackground ?? "#ffffff",
      format
    );

    const browserInput: EChartsAssetRenderInput = {
      spec,
      theme: resolvedTheme,
      background,
      geometryInput: {
        width,
        height,
        outputWidth: req.outputWidth,
        outputHeight: req.outputHeight,
        scale,
        padding,
        autoExpand
      },
      limits: {
        maxEdgePx: this.deps.config.assetMaxEdgePx,
        maxTotalPixels: this.deps.config.assetMaxTotalPixels,
        minScale: 1,
        maxScale: 4
      },
      layoutMode: req.layoutMode
    };

    const fileName = sanitizeAssetFileName(req.fileName, "echarts-chart", format);
    return this.executeBrowserAssetRender(
      "echarts",
      format,
      quality,
      fileName,
      baseOrigin,
      outerSignal,
      async (page) =>
        page.evaluate<BrowserAssetRenderResult, unknown>(async (payload) => {
          const api = (
            globalThis as unknown as {
              __MORPHDOC_RENDER_ASSET__: {
                renderECharts(p: unknown): Promise<BrowserAssetRenderResult>;
              };
            }
          ).__MORPHDOC_RENDER_ASSET__;
          return api.renderECharts(payload);
        }, browserInput as unknown)
    );
  }

  private async executeBrowserAssetRender(
    kind: "mermaid" | "echarts",
    format: AssetOutputFormat,
    quality: number,
    fileName: string,
    baseOrigin: string,
    outerSignal: AbortSignal | undefined,
    runInPage: (
      page: Awaited<ReturnType<Awaited<ReturnType<BrowserPool["ensureStarted"]>>["newPage"]>>
    ) => Promise<BrowserAssetRenderResult>
  ): Promise<AssetRenderArtifact> {
    const started = performance.now();
    const timeoutController = new AbortController();
    const timer = setTimeout(() => {
      timeoutController.abort(new RenderTimeoutError(this.deps.config.pdfTimeoutMs));
    }, this.deps.config.pdfTimeoutMs);

    const signal = outerSignal
      ? AbortSignal.any([outerSignal, timeoutController.signal])
      : timeoutController.signal;

    let release: (() => void) | null = null;
    try {
      release = await this.deps.gate.acquire(signal);
      const browserStarted = performance.now();
      const { result: outcome, blockedRequests } = await this.deps.pool.withIsolatedContext(
        baseOrigin,
        async (context) => {
          const page = await context.newPage();
          const pageErrors: string[] = [];
          page.on("pageerror", (err) => pageErrors.push(err.message));
          await page.goto(`${baseOrigin}/renderer/index.html`, { waitUntil: "load" });
          await page
            .addStyleTag({ url: `${baseOrigin}/renderer/assets/shared/official-fonts/fonts.css` })
            .catch(() => undefined);
          try {
            await page.waitForFunction(
              () =>
                Boolean(
                  (globalThis as unknown as { __MORPHDOC_RENDER_ASSET__?: unknown })
                    .__MORPHDOC_RENDER_ASSET__
                ),
              undefined,
              { timeout: 15_000 }
            );
          } catch (err) {
            if (pageErrors.length > 0) {
              throw new Error(`渲染页脚本异常：${pageErrors.join("；")}`, { cause: err });
            }
            throw err;
          }

          const renderResult = await runInPage(page);

          if (format === "svg") {
            return {
              renderResult,
              data: Buffer.from(renderResult.svg, "utf-8"),
              captureMs: 0
            };
          }

          const captureStarted = performance.now();
          const needTransparentBg =
            renderResult.background.trim().toLowerCase() === "transparent";
          const cdp = await context.newCDPSession(page);
          try {
            if (needTransparentBg) {
              await cdp.send("Emulation.setDefaultBackgroundColorOverride", {
                color: { r: 0, g: 0, b: 0, a: 0 }
              });
            }
            const shot = (await cdp.send("Page.captureScreenshot", {
              format: format === "png" ? "png" : format,
              ...(format === "png" ? {} : { quality }),
              fromSurface: true,
              captureBeyondViewport: true,
              clip: {
                x: 0,
                y: 0,
                width: renderResult.geometry.canvasWidth,
                height: renderResult.geometry.canvasHeight,
                scale: renderResult.geometry.scale
              }
            })) as { data: string };
            return {
              renderResult,
              data: Buffer.from(shot.data, "base64"),
              captureMs: Math.round(performance.now() - captureStarted)
            };
          } finally {
            await cdp.detach().catch(() => undefined);
          }
        },
        signal,
        "zh-CN"
      );

      const verified = validateBinaryOutput(outcome.data, format, {
        maxEdgePx: this.deps.config.assetMaxEdgePx,
        maxTotalPixels: this.deps.config.assetMaxTotalPixels,
        maxOutputBytes: this.deps.config.assetMaxOutputBytes
      });

      const finalWidth = verified.actualWidth ?? outcome.renderResult.geometry.outputWidth;
      const finalHeight = verified.actualHeight ?? outcome.renderResult.geometry.outputHeight;
      const totalMs = Math.round(performance.now() - started);

      return {
        kind,
        format,
        contentType: ASSET_CONTENT_TYPES[format],
        fileName,
        data: outcome.data,
        width: finalWidth,
        height: finalHeight,
        scale: outcome.renderResult.geometry.scale,
        theme: outcome.renderResult.theme,
        background: outcome.renderResult.background,
        ...(outcome.renderResult.layoutUsed ? { layoutUsed: outcome.renderResult.layoutUsed } : {}),
        renderMs: totalMs,
        blockedRequests,
        timings: {
          browserMs: Math.round(performance.now() - browserStarted),
          captureMs: outcome.captureMs
        }
      };
    } catch (error) {
      if (
        timeoutController.signal.aborted &&
        timeoutController.signal.reason instanceof RenderTimeoutError
      ) {
        throw timeoutController.signal.reason;
      }
      if (error instanceof RangeError) {
        throw new InvalidRenderParamsError(error.message, { cause: error });
      }
      if (
        error instanceof Error &&
        (error.message.includes("未知") ||
          error.message.includes("不安全") ||
          error.message.includes("非法"))
      ) {
        throw new InvalidRenderParamsError(error.message, { cause: error });
      }
      throw error;
    } finally {
      clearTimeout(timer);
      release?.();
    }
  }
}
