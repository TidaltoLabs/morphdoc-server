/**
 * 浏览器端同源分页与 DOCX 媒体测量入口：
 * 运行在严格断网、仅限 127.0.0.1 回环挂载的无头 Chromium 页面内：
 * - `window.__MORPHDOC_RENDERER__.render`：基于 `@tidaltolabs/markdown-document/browser` 的 `HeadlessPagedRuntime` 驱动分页与 PDF/预览输出；
 * - `window.__MORPHDOC_RENDER_DOCX_MEDIA__`：复用同一公共内容块注册表与 `@tidaltolabs/markdown-docx/browser` 采集 DOCX 图表、表格几何与行断计划。
 */
import {
  PagedDocumentRuntime as PagingRuntime,
  getPageContentDimensions,
  type ContentBlockRegistry
} from "@tidaltolabs/paging-engine";
import {
  collectContentBlockDiagnostics,
  waitForImages,
  type ContentBlockRunOptions
} from "@tidaltolabs/paging-engine/content-blocks";
import {
  DEFAULT_ECHARTS_THEME,
  type PagedDocumentPayload,
  type PagedDocumentRenderResult
} from "@tidaltolabs/markdown-document/config";
import {
  DIAGRAM_PRINT_POLISH_CSS,
  HeadlessPagedRuntime,
  SHARED_HIGHLIGHT_CSS,
  contentBlockErrors,
  createDocumentContentBlockRegistry,
  documentBaseCss,
  documentInteractionCss,
  enablePrintMediaForPreview,
  markdownPagedBaseStyles,
  parseArticleFromHtml,
  sanitizePreviewImages,
  type BrowserRenderStage
} from "@tidaltolabs/markdown-document/browser";
import type { DocxMediaCapturePlan } from "@tidaltolabs/markdown-docx/config";
import {
  renderDocxMediaCapturePlan,
  type DocxMediaRenderDimensions,
  type DocxMediaRenderHost
} from "@tidaltolabs/markdown-docx/browser";
import {
  renderStandaloneECharts,
  type StandaloneEChartsGeometryPlan
} from "@tidaltolabs/markdown-echarts/browser";
import {
  frameMermaidSvg,
  parseSvgViewBoxSize,
  planMermaidRenderGeometry
} from "@tidaltolabs/markdown-mermaid";
import { createBundledMermaidElkRenderer } from "@tidaltolabs/markdown-mermaid/loader-elk";
import type {
  BrowserAssetRenderResult,
  EChartsAssetRenderInput,
  MermaidAssetRenderInput
} from "../formats/asset-types.js";

declare global {
  interface Window {
    __MORPHDOC_RENDERER__?: {
      render(payload: PagedDocumentPayload): Promise<PagedDocumentRenderResult>;
    };
    __MORPHDOC_STAGE_HOOK__?: (stage: BrowserRenderStage) => Promise<void> | void;
    __MORPHDOC_RENDER_DOCX_MEDIA__?: (
      payload: PagedDocumentPayload,
      dimensions: DocxMediaRenderDimensions
    ) => Promise<DocxMediaCapturePlan>;
    __MORPHDOC_RENDER_ASSET__?: {
      renderMermaid(input: MermaidAssetRenderInput): Promise<BrowserAssetRenderResult>;
      renderECharts(input: EChartsAssetRenderInput): Promise<BrowserAssetRenderResult>;
    };
  }
}

/**
 * 为 `@tidaltolabs/markdown-docx/browser` 提供分页表格几何测量与连续布局舞台宿主实现。
 */
class MorphdocDocxMediaHost implements DocxMediaRenderHost {
  private readonly registry: ContentBlockRegistry;
  private readonly paging: PagingRuntime;
  private continuousStyle: HTMLStyleElement | undefined;
  private activeMermaidFallback = true;

  constructor(private readonly root: HTMLElement) {
    this.registry = createDocumentContentBlockRegistry({
      getMermaidAutoFallback: () => this.activeMermaidFallback
    });
    this.paging = new PagingRuntime(root, this.registry);
  }

  private resetOutputRoot(): void {
    const doc = this.root.ownerDocument;
    for (const stale of doc.head.querySelectorAll("style[data-pagedjs-inserted-styles]")) {
      stale.remove();
    }
    this.continuousStyle?.remove();
    this.continuousStyle = undefined;
    this.root.replaceChildren();
  }

  private parseArticle(payload: PagedDocumentPayload): HTMLElement {
    const article = parseArticleFromHtml(
      this.root.ownerDocument,
      payload.articleHtml,
      "DOCX 渲染输入缺少 #write 文档容器"
    );
    sanitizePreviewImages(article);
    return article;
  }

  private createBlockConfig(payload: PagedDocumentPayload): Record<string, unknown> {
    return {
      mermaid: {
        ...payload.exportConfig.mermaid,
        output: "svg-image"
      },
      echarts: {
        output: payload.exportConfig.echartsOutput ?? "svg",
        theme: payload.exportConfig.echartsTheme ?? DEFAULT_ECHARTS_THEME,
        autoPolish: Boolean(payload.runtimeOptions?.echartsAutoPolish)
      }
    };
  }

  async render(
    payload: PagedDocumentPayload,
    options: {
      target: "pdf" | "preview";
      allowIncompleteTableGeometry?: boolean;
      fitTablesToPageWidth?: boolean;
    }
  ): Promise<Pick<PagedDocumentRenderResult, "echartsErrors" | "mermaidErrors">> {
    this.resetOutputRoot();
    this.activeMermaidFallback = payload.runtimeOptions?.mermaidAutoFallback ?? true;
    const article = this.parseArticle(payload);
    const cover = payload.semanticDocument.regions.find(
      (region) => region.kind === "cover" && region.section
    )?.section;
    const sharedCss = [
      documentBaseCss,
      SHARED_HIGHLIGHT_CSS,
      documentInteractionCss,
      DIAGRAM_PRINT_POLISH_CSS,
      payload.themeCss,
      payload.extraCss ?? ""
    ]
      .filter(Boolean)
      .join("\n");

    const result = await this.paging.render(article, {
      page: payload.exportConfig,
      metadata: {
        title: payload.metadata.title || "Markdown 文档",
        author: payload.metadata.author || "",
        language: payload.metadata.language || "zh-CN"
      },
      fileName: payload.fileName,
      ...(cover ? { cover } : {}),
      target: options.target,
      documentSelector: "#write",
      outputSelector: "#paging-output",
      baseStyles: markdownPagedBaseStyles,
      styles: sharedCss,
      measurementStyles:
        options.target === "preview" ? enablePrintMediaForPreview(sharedCss) : sharedCss,
      blockConfiguration: this.createBlockConfig(payload),
      ...(options.allowIncompleteTableGeometry !== undefined
        ? { allowIncompleteTableGeometry: options.allowIncompleteTableGeometry }
        : {}),
      ...(options.fitTablesToPageWidth !== undefined
        ? { fitTablesToPageWidth: options.fitTablesToPageWidth }
        : {})
    });

    if (!result) {
      throw new Error("DOCX 分页几何测量未返回结果");
    }
    return {
      echartsErrors: contentBlockErrors(result.contentBlockDiagnostics, "echarts"),
      mermaidErrors: contentBlockErrors(result.contentBlockDiagnostics, "mermaid")
    };
  }

  async renderContinuous(
    payload: PagedDocumentPayload,
    options: { geometryCss?: string; themeMedia?: "preview" | "print" } = {}
  ): Promise<Pick<PagedDocumentRenderResult, "echartsErrors" | "mermaidErrors">> {
    await this.paging.destroy().catch(() => undefined);
    this.resetOutputRoot();
    this.activeMermaidFallback = payload.runtimeOptions?.mermaidAutoFallback ?? true;

    const doc = this.root.ownerDocument;
    const style = doc.createElement("style");
    style.dataset.continuousDocxStyle = "true";
    const themeCss =
      options.themeMedia === "preview"
        ? enablePrintMediaForPreview(payload.themeCss)
        : payload.themeCss;
    style.textContent = [
      documentBaseCss,
      SHARED_HIGHLIGHT_CSS,
      DIAGRAM_PRINT_POLISH_CSS,
      themeCss,
      payload.extraCss ?? "",
      documentInteractionCss,
      options.geometryCss ?? ""
    ]
      .filter(Boolean)
      .join("\n");
    doc.head.append(style);
    this.continuousStyle = style;

    const article = this.parseArticle(payload);
    this.registry.identify(article);

    const dimensions = getPageContentDimensions(payload.exportConfig);
    const blockOptions: ContentBlockRunOptions = {
      target: "continuous",
      ...dimensions,
      configuration: this.createBlockConfig(payload)
    };

    await this.registry.render(article, { ...blockOptions, phase: "before-measurement" });
    await doc.fonts.ready;
    this.root.replaceChildren(article);
    const rect = article.getBoundingClientRect();
    await this.registry.render(article, {
      ...blockOptions,
      width: rect.width || blockOptions.width,
      phase: "measurement"
    });
    await waitForImages(article);

    const diagnostics = collectContentBlockDiagnostics(article);
    return {
      echartsErrors: contentBlockErrors(diagnostics, "echarts"),
      mermaidErrors: contentBlockErrors(diagnostics, "mermaid")
    };
  }
}

window.__MORPHDOC_RENDERER__ = {
  async render(payload: PagedDocumentPayload): Promise<PagedDocumentRenderResult> {
    const outputRoot = document.querySelector<HTMLElement>("#paging-output");
    if (!outputRoot) {
      throw new Error("缺少分页输出宿主节点 #paging-output");
    }

    const runtime = new HeadlessPagedRuntime(outputRoot, {
      outputSelector: "#paging-output",
      onStage: async (stage) => {
        await window.__MORPHDOC_STAGE_HOOK__?.(stage);
      }
    });

    return runtime.render(payload);
  }
};

window.__MORPHDOC_RENDER_DOCX_MEDIA__ = async (
  payload: PagedDocumentPayload,
  dimensions: DocxMediaRenderDimensions
): Promise<DocxMediaCapturePlan> => {
  const outputRoot = document.querySelector<HTMLElement>("#paging-output");
  if (!outputRoot) {
    throw new Error("缺少分页输出宿主节点 #paging-output");
  }
  const host = new MorphdocDocxMediaHost(outputRoot);
  return renderDocxMediaCapturePlan(host, outputRoot, payload, dimensions);
};

let sharedMermaidRenderer: ReturnType<typeof createBundledMermaidElkRenderer> | null = null;

function prepareAssetStage(width: number, height: number, background: string): HTMLElement {
  const pagingRoot = document.querySelector<HTMLElement>("#paging-output");
  if (pagingRoot) {
    pagingRoot.style.display = "none";
    pagingRoot.replaceChildren();
  }
  document.documentElement.style.margin = "0";
  document.documentElement.style.padding = "0";
  document.documentElement.style.background = "transparent";
  document.body.style.margin = "0";
  document.body.style.padding = "0";
  document.body.style.background = "transparent";
  document.body.style.overflow = "hidden";

  const stage = document.querySelector<HTMLElement>("#asset-stage");
  if (!stage) {
    throw new Error("缺少图表资产舞台节点 #asset-stage");
  }
  stage.replaceChildren();
  stage.style.position = "fixed";
  stage.style.left = "0";
  stage.style.top = "0";
  stage.style.display = "block";
  stage.style.width = `${width}px`;
  stage.style.height = `${height}px`;
  stage.style.margin = "0";
  stage.style.padding = "0";
  stage.style.overflow = "hidden";
  stage.style.background = background === "transparent" ? "transparent" : background;
  return stage;
}

async function waitForAssetPaint(): Promise<void> {
  if (document.fonts) {
    await document.fonts.ready;
  }
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

function frameEChartsSvgWithPadding(
  chartSvg: string,
  geometry: StandaloneEChartsGeometryPlan,
  background: string
): string {
  const match = /<svg\b([^>]*)>([\s\S]*)<\/svg>\s*$/i.exec(chartSvg.trim());
  if (!match) {
    throw new Error("ECharts 未输出有效 <svg> 根元素");
  }
  const innerAttrs = (match[1] ?? "")
    .replaceAll(/\swidth\s*=\s*["'][^"']*["']/gi, "")
    .replaceAll(/\sheight\s*=\s*["'][^"']*["']/gi, "")
    .replaceAll(/\sx\s*=\s*["'][^"']*["']/gi, "")
    .replaceAll(/\sy\s*=\s*["'][^"']*["']/gi, "")
    .replaceAll(/\sxmlns\s*=\s*["'][^"']*["']/gi, "");
  const innerBody = match[2] ?? "";
  const bgLayer =
    background && background.toLowerCase() !== "transparent"
      ? `<rect width="100%" height="100%" fill="${background}"/>`
      : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${geometry.canvasWidth}" height="${geometry.canvasHeight}"` +
    ` viewBox="0 0 ${geometry.canvasWidth} ${geometry.canvasHeight}">` +
    bgLayer +
    `<svg${innerAttrs} x="${geometry.padding}" y="${geometry.padding}"` +
    ` width="${geometry.logicalWidth}" height="${geometry.logicalHeight}">` +
    `${innerBody}</svg></svg>`
  );
}

window.__MORPHDOC_RENDER_ASSET__ = {
  async renderMermaid(input: MermaidAssetRenderInput): Promise<BrowserAssetRenderResult> {
    if (document.fonts) {
      await document.fonts.ready;
    }
    if (!sharedMermaidRenderer) {
      sharedMermaidRenderer = createBundledMermaidElkRenderer({ idPrefix: "morphdoc-mmd" });
    }
    const { layoutUsed, svg } = await sharedMermaidRenderer.renderSvg(input.code, {
      preset: input.theme,
      strictPreset: true,
      ...(input.layout ? { layout: input.layout } : {}),
      ...(input.fontFamily ? { fontFamily: input.fontFamily } : {}),
      ...(input.fontSize ? { fontSize: input.fontSize } : {})
    });

    const naturalSize = parseSvgViewBoxSize(svg);
    const geometry = planMermaidRenderGeometry(
      naturalSize,
      input.geometryInput,
      input.limits
    );
    const framedSvg = frameMermaidSvg(svg, geometry, { background: input.background });
    const stage = prepareAssetStage(
      geometry.canvasWidth,
      geometry.canvasHeight,
      input.background
    );
    stage.innerHTML = framedSvg;
    await waitForAssetPaint();

    return {
      svg: framedSvg,
      theme: input.theme,
      background: input.background,
      layoutUsed,
      geometry
    };
  },

  async renderECharts(input: EChartsAssetRenderInput): Promise<BrowserAssetRenderResult> {
    if (document.fonts) {
      await document.fonts.ready;
    }
    const scratchHost = document.createElement("div");
    const scratchStage = prepareAssetStage(1280, 720, input.background);
    scratchStage.appendChild(scratchHost);

    const rendered = await renderStandaloneECharts(scratchHost, input.spec, {
      ...input.geometryInput,
      theme: input.theme,
      backgroundColor: input.background,
      limits: input.limits,
      ...(input.layoutMode ? { layoutMode: input.layoutMode } : {})
    });

    const framedSvg = frameEChartsSvgWithPadding(
      rendered.svg,
      rendered.geometry,
      rendered.backgroundColor
    );
    const stage = prepareAssetStage(
      rendered.geometry.canvasWidth,
      rendered.geometry.canvasHeight,
      rendered.backgroundColor
    );
    stage.innerHTML = framedSvg;
    await waitForAssetPaint();

    return {
      svg: framedSvg,
      theme: rendered.theme,
      background: rendered.backgroundColor,
      geometry: rendered.geometry
    };
  }
};
