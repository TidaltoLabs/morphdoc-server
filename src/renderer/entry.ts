/**
 * 浏览器端同源分页与 DOCX 媒体测量入口：
 * 运行在严格断网、仅限 127.0.0.1 回环挂载的无头 Chromium 页面内：
 * - `window.__MORPHDOC_RENDERER__.render`：基于 `@tidaltolabs/markdown-document/browser` 驱动分页与 PDF/预览输出；
 * - `window.__MORPHDOC_RENDER_DOCX_MEDIA__`：基于 `@tidaltolabs/markdown-docx/browser` 与连续布局舞台采集 DOCX 图表、表格几何与行断计划。
 */
import { echartsDomContract, listThemes } from "@tidaltolabs/markdown-echarts";
import { freezeEChartsSvg, renderEChartsBlock } from "@tidaltolabs/markdown-echarts/browser";
import { createImageContentBlock, markdownPagingCss } from "@tidaltolabs/markdown-paging";
import { createEChartsContentBlock } from "@tidaltolabs/markdown-paging-echarts";
import { createMermaidContentBlock } from "@tidaltolabs/markdown-paging-mermaid";
import {
  ContentBlockRegistry,
  PagedDocumentRuntime as PagingRuntime,
  getPageContentDimensions,
  type ContentBlockDiagnostic,
  type ContentBlockExtension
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
  createMermaidLoader,
  documentBaseCss,
  documentInteractionCss,
  enablePrintMediaForPreview,
  polishEChartsSpecJson,
  sanitizePreviewImages,
  type BrowserRenderStage
} from "@tidaltolabs/markdown-document/browser";
import type { DocxMediaCapturePlan } from "@tidaltolabs/markdown-docx/config";
import {
  renderDocxMediaCapturePlan,
  type DocxMediaRenderDimensions,
  type DocxMediaRenderHost
} from "@tidaltolabs/markdown-docx/browser";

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
  }
}

const markdownPagedStyles =
  `${markdownPagingCss.replaceAll("[data-paging-document]", "#write")}\n` +
  "#write .katex-display, #write .md-document-image-block { break-inside: avoid; }";

function contentBlockErrors(
  diagnostics: readonly ContentBlockDiagnostic[],
  extensionId: string
): string[] {
  return diagnostics
    .filter((diagnostic) => diagnostic.extensionId === extensionId)
    .map(({ message }, index) => `图表 ${index + 1}：${message}`);
}

function createDocxEChartsContentBlock(): ContentBlockExtension {
  const availableThemes = new Set(listThemes().map(({ name }) => name));
  const extension = createEChartsContentBlock(() =>
    Promise.resolve({ renderEChartsBlock, freezeEChartsSvg })
  );

  return {
    ...extension,
    async load() {
      const renderer = await extension.load();
      return {
        ...renderer,
        async render(...args: Parameters<typeof renderer.render>) {
          const [, nodes, configuration] = args;
          const cfg =
            configuration && typeof configuration === "object"
              ? (configuration as Record<string, unknown>)
              : {};
          const themeCandidate = typeof cfg.theme === "string" ? cfg.theme : "";
          const resolvedTheme =
            themeCandidate &&
            themeCandidate !== DEFAULT_ECHARTS_THEME &&
            themeCandidate !== "document" &&
            availableThemes.has(themeCandidate)
              ? themeCandidate
              : undefined;

          if (resolvedTheme || Boolean(cfg.autoPolish)) {
            for (const node of nodes) {
              const defEl = node.querySelector(`.${echartsDomContract.definitionClass}`);
              if (!defEl?.textContent) continue;
              try {
                const parsed = JSON.parse(defEl.textContent) as Record<string, unknown>;
                let spec = parsed;
                if (resolvedTheme && (!("theme" in spec) || spec.theme === "document")) {
                  spec = { ...spec, theme: resolvedTheme };
                }
                if (cfg.autoPolish) {
                  spec = polishEChartsSpecJson(spec);
                }
                defEl.textContent = JSON.stringify(spec);
              } catch {
                // 保持原始异常定义交由内容块诊断上报
              }
            }
          }
          await renderer.render(...args);
        }
      };
    }
  };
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
    this.registry = new ContentBlockRegistry();
    this.registry.register(
      createMermaidContentBlock(
        createMermaidLoader(() => ({ autoFallback: this.activeMermaidFallback }))
      )
    );
    this.registry.register(createDocxEChartsContentBlock());
    this.registry.register(createImageContentBlock());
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
    const doc = this.root.ownerDocument;
    const template = doc.createElement("template");
    template.innerHTML = payload.articleHtml;
    const article = template.content.querySelector<HTMLElement>("#write");
    if (!article) {
      throw new Error("DOCX 渲染输入缺少 #write 文档容器");
    }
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
      baseStyles: markdownPagedStyles,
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
