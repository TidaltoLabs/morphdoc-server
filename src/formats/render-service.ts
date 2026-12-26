/**
 * 通用无头文档渲染核心编排器：
 * 整合参数校验与归一化、Markdown 安全渲染、受控图片解析、主题解析、
 * Playwright Chromium 同源分页打印与格式处理器注册中心。
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  MarkdownDocumentParseError,
  createPagedDocumentPayload,
  normalizeExportConfig,
  parseDocumentFrontMatter,
  renderMarkdown,
  shorthandRenderOptionsSchema,
  summarizeHtmlDiagnostics,
  type PagedDocumentPayload,
  type PagedDocumentRenderResult,
  type PartialExportConfigInput
} from "@tidaltolabs/markdown-document";
import { SHARED_HTML_BASE_CSS } from "@tidaltolabs/markdown-document/browser";
import {
  docxHtmlModeSchema,
  type DocxHtmlMode
} from "@tidaltolabs/markdown-docx/config";
import { prepareMarkdownForDocxHtml } from "@tidaltolabs/markdown-docx/engine";
import { generatePagedPdf } from "@tidaltolabs/paging-pdf";
import { createPlaywrightPdfSession } from "@tidaltolabs/paging-pdf/playwright";
import type { ServiceConfig } from "../config.js";
import type { BrowserPool } from "../runtime/browser-pool.js";
import type { ConcurrencyGate } from "../runtime/concurrency-gate.js";
import type { createImageResolver } from "../security/image-resolver.js";
import type { ThemeRegistry } from "../themes/theme-registry.js";
import type { DocxService } from "./docx-service.js";
import {
  OutputFormatRegistry,
  type FormatExecutionContext,
  type OutputArtifact,
  type PreparedDocument,
  type RenderStage
} from "./output-format.js";

const require = createRequire(import.meta.url);
const echartsBaseCss = readFileSync(
  require.resolve("@tidaltolabs/markdown-echarts/styles.css"),
  "utf-8"
);
const blockStylerBaseCss = readFileSync(
  require.resolve("@tidaltolabs/markdown-block-styler/styles.css"),
  "utf-8"
);

export const renderRequestSchema = shorthandRenderOptionsSchema.extend({
  markdown: z.string().min(1, "markdown 不能为空"),
  language: z.string().trim().min(1).max(30).optional(),
  fileName: z.string().trim().max(240).optional(),
  resources: z.unknown().optional(),
  exportConfig: z.record(z.string(), z.unknown()).optional(),
  includeCover: z.boolean().optional(),
  breaks: z.boolean().optional(),
  enableBlockStyler: z.boolean().optional(),
  echartsAutoPolish: z.boolean().optional(),
  mermaidAutoFallback: z.boolean().optional(),
  extraCss: z.string().max(512 * 1024).optional(),
  rawHtml: z.enum(["safe", "off"]).optional(),
  detailsMode: z.enum(["native", "expand-all"]).optional(),
  htmlMode: docxHtmlModeSchema.optional()
});

export const renderDocumentSchema = z.object({
  markdown: z.string(),
  language: z.string().trim().min(1).max(30).optional(),
  resources: z.unknown().optional(),
  includeCover: z.boolean().optional(),
  breaks: z.boolean().optional(),
  enableBlockStyler: z.boolean().optional(),
  rawHtml: z.enum(["safe", "off"]).optional(),
  detailsMode: z.enum(["native", "expand-all"]).optional()
});

export type RenderDocumentInput = z.infer<typeof renderRequestSchema>;

export class PayloadTooLargeError extends Error {
  readonly statusCode = 413;
  constructor(byteSize: number, maxBytes: number) {
    super(`Markdown 正文体积（${byteSize} 字节）超过限制（${maxBytes} 字节）`);
    this.name = "PayloadTooLargeError";
  }
}

export class RenderTimeoutError extends Error {
  readonly statusCode = 504;
  constructor(timeoutMs: number) {
    super(`文档渲染超时（超过 ${timeoutMs} ms）`);
    this.name = "RenderTimeoutError";
  }
}

export class InvalidRenderParamsError extends Error {
  readonly statusCode = 400;
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "InvalidRenderParamsError";
  }
}

/** 构造安全的下载文件名 */
export function resolveSafeFileName(
  preferred: string | undefined,
  title: string | undefined,
  ext: "pdf" | "html" | "docx"
): string {
  const raw = (preferred || title || "morphdoc-document")
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")
    .replace(/\.(?:md|markdown|pdf|html|docx)$/i, "")
    .replace(/[.\s]+$/g, "");
  return `${raw || "document"}.${ext}`;
}

export interface RenderServiceDependencies {
  config: ServiceConfig;
  themes: ThemeRegistry;
  imageResolver: ReturnType<typeof createImageResolver>;
  gate: ConcurrencyGate;
  pool: BrowserPool;
  docxService?: DocxService | undefined;
}

export class RenderService {
  readonly formats = new OutputFormatRegistry();

  constructor(private readonly deps: RenderServiceDependencies) {
    this.formats.register({
      format: "pdf",
      execute: (prepared, ctx) => this.executePdf(prepared, ctx)
    });
    this.formats.register({
      format: "preview-html",
      execute: (prepared, ctx) => this.executePreviewHtml(prepared, ctx)
    });
    if (deps.docxService) {
      const docxService = deps.docxService;
      this.formats.register({
        format: "docx",
        execute: (prepared, ctx) => docxService.execute(prepared, ctx)
      });
    }
  }

  /** 对 Markdown 正文与内嵌图片资源执行无头 HTML/语义结构渲染（无需启动浏览器） */
  async renderDocument(rawInput: unknown, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const req = renderDocumentSchema.parse(rawInput ?? {});
    const bytes = Buffer.byteLength(req.markdown, "utf8");
    if (bytes > this.deps.config.maxMarkdownBytes) {
      throw new PayloadTooLargeError(bytes, this.deps.config.maxMarkdownBytes);
    }

    let resolvedImages;
    try {
      resolvedImages = await this.deps.imageResolver(req.markdown, req.resources, signal);
    } catch (err) {
      if (signal?.aborted) {
        throw err;
      }
      throw new InvalidRenderParamsError(
        err instanceof Error ? err.message : "图片素材解析失败",
        { cause: err }
      );
    }

    try {
      return renderMarkdown(req.markdown, {
        ...(req.language ? { language: req.language } : {}),
        imageSourceMap: resolvedImages.sources,
        warnings: resolvedImages.warnings,
        breaks: Boolean(req.breaks),
        enableBlockStyler: Boolean(req.enableBlockStyler),
        includeFallbackCover: Boolean(req.includeCover),
        htmlPolicy: { rawHtml: req.rawHtml ?? "safe" },
        detailsMode: req.detailsMode ?? "native"
      });
    } catch (err) {
      if (err instanceof MarkdownDocumentParseError) {
        throw new InvalidRenderParamsError(err.message, { cause: err });
      }
      throw err;
    }
  }

  /** 对同步或异步请求执行统一输入解析、文档渲染、资源预检与配置归一化 */
  async prepareDocument(
    rawInput: unknown,
    target: "pdf" | "preview" | "docx",
    onStage?: (stage: RenderStage) => void | Promise<void>,
    signal?: AbortSignal
  ): Promise<PreparedDocument> {
    signal?.throwIfAborted();
    const req = renderRequestSchema.parse(rawInput ?? {});
    const bytes = Buffer.byteLength(req.markdown, "utf8");
    if (bytes > this.deps.config.maxMarkdownBytes) {
      throw new PayloadTooLargeError(bytes, this.deps.config.maxMarkdownBytes);
    }

    await onStage?.("parsing");

    // 仅轻量预解析 Front Matter 与主题字段，避免整篇文档执行两次完整 Markdown 渲染
    let frontMatter;
    try {
      frontMatter = parseDocumentFrontMatter(req.markdown, {
        language: req.language
      });
    } catch (err) {
      if (err instanceof MarkdownDocumentParseError) {
        throw new InvalidRenderParamsError(err.message, { cause: err });
      }
      throw err;
    }

    const partialExport = req.exportConfig as PartialExportConfigInput | undefined;
    const requestedThemeId =
      req.theme ??
      partialExport?.themeId ??
      frontMatter.frontMatterTheme ??
      this.deps.config.defaultThemeId;

    const themeBundle = await this.deps.themes.resolveThemeBundle(requestedThemeId);

    let exportConfig;
    try {
      exportConfig = normalizeExportConfig({
        exportConfig: partialExport,
        shorthand: {
          theme: req.theme,
          paperSize: req.paperSize,
          orientation: req.orientation,
          margins: req.margins,
          scale: req.scale,
          printBackground: req.printBackground,
          pageBreakBeforeH1: req.pageBreakBeforeH1,
          headerText: req.headerText,
          footerText: req.footerText
        },
        themeDefaults: themeBundle.summary.pageDefaults,
        fallbackThemeId: themeBundle.summary.id
      });
    } catch (err) {
      if (err instanceof z.ZodError) {
        const msg = err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("；");
        throw new InvalidRenderParamsError(`导出配置无效：${msg}`, { cause: err });
      }
      throw err;
    }

    signal?.throwIfAborted();
    await onStage?.("resolving_assets");
    let resolvedImages;
    try {
      resolvedImages = await this.deps.imageResolver(req.markdown, req.resources, signal);
    } catch (err) {
      if (signal?.aborted) {
        throw err;
      }
      throw new InvalidRenderParamsError(
        err instanceof Error ? err.message : "图片素材解析失败",
        { cause: err }
      );
    }

    const includeFallbackCover =
      req.includeCover ??
      (themeBundle.summary.defaultCover && Boolean(frontMatter.metadata.title));

    const effectiveRawHtml = req.rawHtml ?? "safe";
    // PDF 与 DOCX 默认展开 `<details>` 折叠块以便印刷阅读，网页预览默认保持原生折叠
    const effectiveDetailsMode =
      req.detailsMode ?? (target === "preview" ? "native" : "expand-all");
    const renderOptions = {
      ...(req.language ? { language: req.language } : {}),
      imageSourceMap: resolvedImages.sources,
      warnings: resolvedImages.warnings,
      breaks: Boolean(req.breaks),
      enableBlockStyler: Boolean(req.enableBlockStyler),
      includeFallbackCover,
      htmlPolicy: { rawHtml: effectiveRawHtml },
      detailsMode: effectiveDetailsMode
    };

    let rendered;
    try {
      rendered = renderMarkdown(req.markdown, renderOptions);
    } catch (err) {
      if (err instanceof MarkdownDocumentParseError) {
        throw new InvalidRenderParamsError(err.message, { cause: err });
      }
      throw err;
    }

    // DOCX HTML 快照打通：仅对用于浏览器媒体捕获的 payloadDocument 注入快照包装，保持主 rendered.markdownBody 干净
    let effectiveHtmlMode: DocxHtmlMode | undefined;
    let payloadDocument = rendered;
    if (target === "docx") {
      effectiveHtmlMode =
        effectiveRawHtml === "off" ? "raw-text" : (req.htmlMode ?? "auto");
      if (effectiveHtmlMode !== "raw-text") {
        // 禁止向 prepareMarkdownForDocxHtml 提前传入 imageSourceMap，防止被拦截/失败的 SVG data URI
        // 在 browserMarkdown 中变成 ![](data:image/svg+xml;...) 并被 markdown-it validateLink 拒为纯文本。
        // 统一交由下方 renderMarkdown(..., renderOptions) 在渲染与清洗阶段安全替换并挂载 md-document-image。
        const preparedHtml = prepareMarkdownForDocxHtml(rendered.markdownBody, {
          htmlMode: effectiveHtmlMode
        });
        if (
          preparedHtml.snapshotBlocks.length > 0 ||
          preparedHtml.browserMarkdown !== rendered.markdownBody
        ) {
          const previewRendered = renderMarkdown(
            preparedHtml.browserMarkdown,
            {
              ...renderOptions,
              // 预览包装稿仅用于浏览器 DOM 快照采集，避免重复合并图片 warning
              warnings: []
            }
          );
          payloadDocument = {
            ...rendered,
            articleHtml: previewRendered.articleHtml,
            bodyHtml: previewRendered.bodyHtml
          };
        }
      }
    }

    // 构造新 metadata 副本做元数据兜底，避免原地修改配置对象
    const finalExportConfig = {
      ...exportConfig,
      metadata: {
        ...exportConfig.metadata,
        title: exportConfig.metadata.title || rendered.metadata.title,
        author: exportConfig.metadata.author || rendered.metadata.author,
        language: exportConfig.metadata.language || rendered.metadata.language
      }
    };

    const fileName = resolveSafeFileName(
      req.fileName,
      rendered.metadata.title,
      target === "pdf" ? "pdf" : target === "docx" ? "docx" : "html"
    );

    const extraCss = [
      echartsBaseCss,
      req.enableBlockStyler ? blockStylerBaseCss : "",
      SHARED_HTML_BASE_CSS,
      req.extraCss ?? ""
    ]
      .filter(Boolean)
      .join("\n");

    const payload = createPagedDocumentPayload({
      document: payloadDocument,
      fileName,
      themeCss: themeBundle.css,
      extraCss,
      exportConfig: finalExportConfig,
      runtimeOptions: {
        target: target === "preview" ? "preview" : "pdf",
        echartsAutoPolish: Boolean(req.echartsAutoPolish),
        mermaidAutoFallback: req.mermaidAutoFallback ?? true
      }
    });

    return {
      rendered,
      payload,
      themeId: themeBundle.summary.id,
      fileName,
      ...(effectiveHtmlMode !== undefined ? { htmlMode: effectiveHtmlMode } : {})
    };
  }

  /** 执行同步渲染并返回标准化产物 */
  async renderSync(
    format: "pdf" | "preview-html" | "docx",
    rawInput: unknown,
    baseOrigin: string,
    outerSignal?: AbortSignal
  ): Promise<OutputArtifact> {
    const started = performance.now();
    const target = format === "pdf" ? "pdf" : format === "docx" ? "docx" : "preview";

    const timeoutController = new AbortController();
    const timer = setTimeout(() => {
      timeoutController.abort(new RenderTimeoutError(this.deps.config.pdfTimeoutMs));
    }, this.deps.config.pdfTimeoutMs);

    const signal = outerSignal
      ? AbortSignal.any([outerSignal, timeoutController.signal])
      : timeoutController.signal;

    let release: (() => void) | null = null;
    try {
      const prepared = await this.prepareDocument(rawInput, target, undefined, signal);
      release = await this.deps.gate.acquire(signal);
      const handler = this.formats.get(format);
      const artifact = await handler.execute(prepared, {
        baseOrigin,
        signal
      });
      return {
        ...artifact,
        renderMs: Math.round(performance.now() - started)
      };
    } catch (error) {
      if (
        timeoutController.signal.aborted &&
        timeoutController.signal.reason instanceof RenderTimeoutError
      ) {
        throw timeoutController.signal.reason;
      }
      throw error;
    } finally {
      clearTimeout(timer);
      release?.();
    }
  }

  /** 在已获得并发槽位后执行具体格式输出（供异步任务协调器调用） */
  async executeWithPermit(
    format: string,
    prepared: PreparedDocument,
    context: FormatExecutionContext
  ): Promise<OutputArtifact> {
    const handler = this.formats.get(format);
    return handler.execute(prepared, context);
  }

  private async prepareBrowserPage(
    page: Awaited<ReturnType<Awaited<ReturnType<BrowserPool["ensureStarted"]>>["newPage"]>>,
    baseOrigin: string,
    onStage?: (stage: RenderStage) => void | Promise<void>
  ): Promise<void> {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    if (onStage) {
      await page.exposeFunction("__MORPHDOC_STAGE_HOOK__", (stage: string) => {
        if (stage === "rendering_media" || stage === "paginating") {
          void onStage(stage);
        }
      });
    }
    await page.goto(`${baseOrigin}/renderer/index.html`, { waitUntil: "load" });
    try {
      await page.waitForFunction(
        () =>
          Boolean(
            (globalThis as unknown as { __MORPHDOC_RENDERER__?: unknown })
              .__MORPHDOC_RENDERER__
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
  }

  private async executePdf(
    prepared: PreparedDocument,
    ctx: FormatExecutionContext
  ): Promise<OutputArtifact> {
    const started = performance.now();
    const { result: outcome, blockedRequests } =
      await this.deps.pool.withIsolatedContext(
        ctx.baseOrigin,
        async (context) => {
          const baseSession = createPlaywrightPdfSession<
            PagedDocumentPayload,
            PagedDocumentRenderResult,
            Uint8Array,
            Awaited<ReturnType<typeof context.newPage>>
          >({
            createPage: () => context.newPage(),
            preparePage: async (page) => {
              await page.emulateMedia({ media: "print" });
              await this.prepareBrowserPage(page, ctx.baseOrigin, ctx.onStage);
            },
            renderPage: async (page, input) => {
              return page.evaluate(async (payload) => {
                const api = (
                  globalThis as unknown as {
                    __MORPHDOC_RENDERER__: {
                      render(p: typeof payload): Promise<PagedDocumentRenderResult>;
                    };
                  }
                ).__MORPHDOC_RENDERER__;
                return api.render(payload);
              }, input);
            },
            close: async () => undefined
          });

          const session = {
            ...baseSession,
            async print(
              plan: Parameters<typeof baseSession.print>[0],
              sig?: AbortSignal
            ) {
              await ctx.onStage?.("printing");
              return baseSession.print(plan, sig);
            }
          };

          return generatePagedPdf(
            prepared.payload,
            {
              background: prepared.payload.exportConfig.print.background,
              scale: prepared.payload.exportConfig.print.scale
            },
            session,
            ctx.signal
          );
        },
        ctx.signal,
        prepared.rendered.metadata.language
      );

    const pdfBuf = Buffer.from(outcome.pdf);
    if (!pdfBuf.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
      throw new Error("Chromium 生成的产物未通过 %PDF- 文件魔数校验");
    }

    return {
      format: "pdf",
      contentType: "application/pdf",
      fileName: prepared.fileName,
      data: pdfBuf,
      pageCount: outcome.result.pageCount,
      bodyPageCount: outcome.result.bodyPageCount,
      themeId: prepared.themeId,
      renderMs: Math.round(performance.now() - started),
      blockedRequests,
      warnings: [...prepared.rendered.warnings],
      diagnostics: outcome.result.diagnostics,
      htmlDiagnostics: [...(prepared.rendered.htmlDiagnostics ?? [])],
      htmlDiagnosticsSummary:
        prepared.rendered.htmlDiagnosticsSummary ?? summarizeHtmlDiagnostics([]),
      echartsErrors: outcome.result.echartsErrors,
      mermaidErrors: outcome.result.mermaidErrors,
      timings: {
        ...outcome.result.timings,
        navigationMs: Math.round(outcome.timings.navigationMs),
        documentRenderMs: Math.round(outcome.timings.documentRenderMs),
        pdfPrintMs: Math.round(outcome.timings.pdfPrintMs)
      }
    };
  }

  private async executePreviewHtml(
    prepared: PreparedDocument,
    ctx: FormatExecutionContext
  ): Promise<OutputArtifact> {
    const started = performance.now();
    const { result: outcome, blockedRequests } =
      await this.deps.pool.withIsolatedContext(
        ctx.baseOrigin,
        async (context) => {
          const page = await context.newPage();
          await this.prepareBrowserPage(page, ctx.baseOrigin, ctx.onStage);
          const evaluated = await page.evaluate(async (payload) => {
            const api = (
              globalThis as unknown as {
                __MORPHDOC_RENDERER__: {
                  render(p: typeof payload): Promise<PagedDocumentRenderResult>;
                };
              }
            ).__MORPHDOC_RENDERER__;
            return api.render(payload);
          }, prepared.payload);
          await ctx.onStage?.("printing");
          return evaluated;
        },
        ctx.signal,
        prepared.rendered.metadata.language
      );

    return {
      format: "preview-html",
      contentType: "text/html; charset=utf-8",
      fileName: prepared.fileName,
      data: Buffer.from(outcome.previewHtml ?? "", "utf-8"),
      pageCount: outcome.pageCount,
      bodyPageCount: outcome.bodyPageCount,
      themeId: prepared.themeId,
      renderMs: Math.round(performance.now() - started),
      blockedRequests,
      warnings: [...prepared.rendered.warnings],
      diagnostics: outcome.diagnostics,
      htmlDiagnostics: [...(prepared.rendered.htmlDiagnostics ?? [])],
      htmlDiagnosticsSummary:
        prepared.rendered.htmlDiagnosticsSummary ?? summarizeHtmlDiagnostics([]),
      echartsErrors: outcome.echartsErrors,
      mermaidErrors: outcome.mermaidErrors,
      timings: { ...outcome.timings }
    };
  }
}
