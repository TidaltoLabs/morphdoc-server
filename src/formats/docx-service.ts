/**
 * 可选 DOCX 格式执行器（DocxService）：
 * - 在运行前通过 `PandocRuntime.probe()` 检测外部 Pandoc 3.9.0.2 可用性，未安装时优雅降级为 HTTP 503；
 * - 复用同一受控断网 Chromium 池执行 CSS 主题样式 Token 采集与媒体/表格几何测量 + CDP 高清截图；
 * - 调用 `@tidaltolabs/markdown-docx/engine` 生成高保真、内嵌受控字体的 `.docx` 二进制。
 */
import { performance } from "node:perf_hooks";
import { summarizeHtmlDiagnostics } from "@tidaltolabs/markdown-document";
import { SHARED_HIGHLIGHT_CSS } from "@tidaltolabs/markdown-document/browser";
import {
  DOCX_MIME_TYPE,
  createDocxFileName,
  docxMediaCapturePlanSchema,
  type DocxCapability
} from "@tidaltolabs/markdown-docx/config";
import {
  createDocxThemeStyleCaptureScript,
  createDocxThemeStyleFingerprint,
  createExplicitDocxThemeStyleSnapshot,
  normalizeDocxThemeMappingConfig,
  parseDocxThemeStyleRuntimeCapture,
  resolveDocxThemeTokens,
  type DocxThemeStyleCaptureRequest,
  type DocxThemeStyleSnapshot
} from "@tidaltolabs/markdown-docx/theme";
import {
  PandocDocxConverter,
  PandocRuntime,
  buildPreparedDocxMedia,
  computeDocxContentDimensions,
  type PandocDocxConversionInput,
  type PandocDocxConversionResult,
  type PandocRuntimeResolution
} from "@tidaltolabs/markdown-docx/engine";
import type { ServiceConfig } from "../config.js";
import type { BrowserPool } from "../runtime/browser-pool.js";
import type { ThemeRegistry } from "../themes/theme-registry.js";
import type { FormatExecutionContext, OutputArtifact, PreparedDocument } from "./output-format.js";

export class DocxRuntimeUnavailableError extends Error {
  readonly statusCode = 503;
  readonly code = "DOCX_RUNTIME_UNAVAILABLE";

  constructor(readonly capability: Exclude<DocxCapability, { status: "available" }>) {
    super(`当前服务未启用或缺少匹配的 Pandoc 运行时：${capability.message}`);
    this.name = "DocxRuntimeUnavailableError";
  }
}

export interface PandocRuntimePort {
  probe(): Promise<PandocRuntimeResolution>;
}

export interface PandocConverterPort {
  convert(
    input: PandocDocxConversionInput,
    signal?: AbortSignal
  ): Promise<PandocDocxConversionResult>;
}

export interface DocxServiceDependencies {
  config: ServiceConfig;
  themes: ThemeRegistry;
  pool: BrowserPool;
  pandocRuntime?: PandocRuntimePort | undefined;
  pandocConverter?: PandocConverterPort | undefined;
}

export class DocxService {
  private readonly runtime: PandocRuntimePort;
  private readonly converter: PandocConverterPort;
  private readonly snapshotCache = new Map<string, DocxThemeStyleSnapshot>();

  constructor(private readonly deps: DocxServiceDependencies) {
    const ownedRuntime = deps.pandocRuntime ? undefined : new PandocRuntime();
    this.runtime = deps.pandocRuntime ?? ownedRuntime!;
    this.converter =
      deps.pandocConverter ??
      new PandocDocxConverter({
        runtime: ownedRuntime ?? new PandocRuntime()
      });
  }

  /** 探测当前宿主/容器中的 Pandoc 3.9.0.2 可用状态 */
  async getCapability(): Promise<DocxCapability> {
    const resolution = await this.runtime.probe();
    return resolution.capability;
  }

  /** 执行同步或异步队列内的完整 DOCX 生成流水线 */
  async execute(
    prepared: PreparedDocument,
    ctx: FormatExecutionContext
  ): Promise<OutputArtifact> {
    const totalStarted = performance.now();
    const probeStarted = performance.now();
    const resolution = await this.runtime.probe();
    const probeMs = performance.now() - probeStarted;
    if (resolution.capability.status !== "available") {
      throw new DocxRuntimeUnavailableError(resolution.capability);
    }

    ctx.signal.throwIfAborted();
    await ctx.onStage?.("rendering_media");

    const themeRecord = await this.deps.themes.getThemeRecord(prepared.themeId);
    const themeFonts = await this.deps.themes.getDocxFonts(themeRecord.manifest.id);
    const mappingConfig = normalizeDocxThemeMappingConfig(themeRecord.manifest);
    const fullThemeCss = [
      SHARED_HIGHLIGHT_CSS,
      prepared.payload.themeCss,
      prepared.payload.extraCss ?? ""
    ]
      .filter(Boolean)
      .join("\n");
    const themeFingerprint = await createDocxThemeStyleFingerprint(
      themeRecord.manifest.id,
      fullThemeCss
    );
    const needBrowserThemeCapture =
      mappingConfig.mode !== "explicit" && !this.snapshotCache.has(themeFingerprint);

    const dimensions = computeDocxContentDimensions(
      prepared.payload.exportConfig.paper,
      themeRecord.manifest.pageDefaults?.margins
    );
    const mediaStarted = performance.now();

    const { result: browserOutcome, blockedRequests } =
      await this.deps.pool.withIsolatedContext(
        ctx.baseOrigin,
        async (context) => {
          const page = await context.newPage();
          page.setDefaultTimeout(this.deps.config.pdfTimeoutMs);
          page.setDefaultNavigationTimeout(this.deps.config.pdfTimeoutMs);
          await page.emulateMedia({ media: "print" });

          const pageErrors: string[] = [];
          page.on("pageerror", (err) => pageErrors.push(err.message));

          await page.goto(`${ctx.baseOrigin}/renderer/index.html`, { waitUntil: "load" });
          try {
            await page.waitForFunction(
              () =>
                Boolean(
                  (
                    globalThis as unknown as {
                      __MORPHDOC_RENDER_DOCX_MEDIA__?: unknown;
                    }
                  ).__MORPHDOC_RENDER_DOCX_MEDIA__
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

          let capturedSnapshot: DocxThemeStyleSnapshot | undefined;
          if (needBrowserThemeCapture) {
            const styleReq: DocxThemeStyleCaptureRequest = {
              themeId: themeRecord.manifest.id,
              themeFingerprint,
              themeCss: fullThemeCss,
              baseUrl: `${ctx.baseOrigin}/renderer/index.html`
            };
            const rawCapture = await page.evaluate(
              createDocxThemeStyleCaptureScript(styleReq)
            );
            capturedSnapshot = parseDocxThemeStyleRuntimeCapture(styleReq, rawCapture);
          }

          const rawPlan = await page.evaluate(
            async ({ payload, dims }) => {
              const fn = (
                globalThis as unknown as {
                  __MORPHDOC_RENDER_DOCX_MEDIA__: (
                    p: typeof payload,
                    d: typeof dims
                  ) => Promise<unknown>;
                }
              ).__MORPHDOC_RENDER_DOCX_MEDIA__;
              return fn(payload, dims);
            },
            { payload: prepared.payload, dims: dimensions }
          );

          const parsedPlan = docxMediaCapturePlanSchema.parse(rawPlan);
          const captures = new Map<string, Buffer>();
          if (parsedPlan.targets.length > 0) {
            const cdp = await page.context().newCDPSession(page);
            try {
              for (const target of parsedPlan.targets) {
                ctx.signal.throwIfAborted();
                const shot = (await cdp.send("Page.captureScreenshot", {
                  format: "png",
                  fromSurface: true,
                  captureBeyondViewport: true,
                  clip: {
                    x: target.captureX,
                    y: target.captureY,
                    width: target.captureWidthPx,
                    height: target.captureHeightPx,
                    scale: target.rasterScale
                  }
                })) as { data: string };
                captures.set(target.id, Buffer.from(shot.data, "base64"));
              }
            } finally {
              await cdp.detach().catch(() => undefined);
            }
          }

          return { parsedPlan, captures, capturedSnapshot };
        },
        ctx.signal,
        prepared.rendered.metadata.language
      );

    const mediaMs = performance.now() - mediaStarted;
    ctx.signal.throwIfAborted();

    if (browserOutcome.capturedSnapshot) {
      this.snapshotCache.set(themeFingerprint, browserOutcome.capturedSnapshot);
      // 简单有界 LRU 防止长期运行内存增长
      if (this.snapshotCache.size > 32) {
        const oldest = this.snapshotCache.keys().next().value;
        if (oldest) this.snapshotCache.delete(oldest);
      }
    }

    const snapshot =
      mappingConfig.mode === "explicit"
        ? createExplicitDocxThemeStyleSnapshot(themeRecord.manifest.id, themeFingerprint)
        : this.snapshotCache.get(themeFingerprint) ??
          createExplicitDocxThemeStyleSnapshot(themeRecord.manifest.id, themeFingerprint);
    const themeTokens = resolveDocxThemeTokens({
      snapshot,
      config: mappingConfig
    });

    const media = buildPreparedDocxMedia(
      browserOutcome.parsedPlan,
      browserOutcome.captures,
      prepared.rendered.warnings
    );

    await ctx.onStage?.("printing");
    const conversion = await this.converter.convert(
      {
        markdown: prepared.rendered.markdownBody,
        fileName: prepared.payload.fileName,
        language: prepared.rendered.metadata.language || "zh-CN",
        exportConfig: prepared.payload.exportConfig,
        theme: themeRecord.manifest,
        themeTokens,
        fonts: themeFonts,
        metadata: prepared.rendered.metadata,
        semanticDocument: prepared.rendered.semanticDocument,
        media,
        ...(prepared.htmlMode !== undefined ? { htmlMode: prepared.htmlMode } : {})
      },
      ctx.signal
    );

    const tokenWarnings = themeTokens.diagnostics
      .filter((d) => d.severity !== "info")
      .map((d) => d.message);

    const docxFileName = createDocxFileName(prepared.payload.fileName);

    return {
      format: "docx",
      contentType: DOCX_MIME_TYPE,
      fileName: docxFileName,
      data: Buffer.from(
        conversion.docx.buffer,
        conversion.docx.byteOffset,
        conversion.docx.byteLength
      ),
      pageCount: 0,
      bodyPageCount: 0,
      themeId: prepared.themeId,
      renderMs: Math.round(performance.now() - totalStarted),
      blockedRequests,
      warnings: [...media.warnings, ...tokenWarnings],
      diagnostics: [],
      htmlDiagnostics: [...(prepared.rendered.htmlDiagnostics ?? [])],
      htmlDiagnosticsSummary:
        prepared.rendered.htmlDiagnosticsSummary ?? summarizeHtmlDiagnostics([]),
      echartsErrors: media.echartsErrors,
      mermaidErrors: media.mermaidErrors,
      timings: {
        probeMs: Math.round(probeMs),
        mediaMs: Math.round(mediaMs),
        referenceMs: Math.round(conversion.timings.referenceMs),
        pandocMs: Math.round(conversion.timings.pandocMs),
        validationMs: Math.round(conversion.timings.validationMs)
      }
    };
  }
}
