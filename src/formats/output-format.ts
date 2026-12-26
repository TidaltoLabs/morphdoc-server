/**
 * 输出格式扩展端口与注册中心：
 * 内置 `pdf`、`preview-html` 与可选 `docx` 格式处理器（DOCX 在缺省 Pandoc 环境下优雅降级）。
 */
import type {
  HtmlDiagnosticSummary,
  PagedDocumentPayload,
  PagedDocumentRenderResult,
  RenderedMarkdown
} from "@tidaltolabs/markdown-document";
import type { DocxHtmlMode } from "@tidaltolabs/markdown-docx/config";

export type ContentBlockDiagnostic = PagedDocumentRenderResult["diagnostics"][number];
export type HtmlSanitizeDiagnostic = NonNullable<RenderedMarkdown["htmlDiagnostics"]>[number];

export type BuiltinOutputFormat = "pdf" | "preview-html" | "docx";

export type RenderStage =
  | "queued"
  | "parsing"
  | "resolving_assets"
  | "rendering_media"
  | "paginating"
  | "printing"
  | "saving_artifact"
  | "completed"
  | "failed"
  | "cancelled";

export interface PreparedDocument {
  rendered: RenderedMarkdown;
  payload: PagedDocumentPayload;
  themeId: string;
  fileName: string;
  /** DOCX 分级混合 HTML 路由模式（仅 `docx` 目标生效） */
  htmlMode?: DocxHtmlMode | undefined;
}

export interface OutputArtifact {
  format: string;
  contentType: string;
  fileName: string;
  data: Buffer;
  pageCount: number;
  bodyPageCount: number;
  themeId: string;
  renderMs: number;
  blockedRequests: number;
  warnings: string[];
  diagnostics: ContentBlockDiagnostic[];
  htmlDiagnostics: HtmlSanitizeDiagnostic[];
  htmlDiagnosticsSummary: HtmlDiagnosticSummary;
  echartsErrors: string[];
  mermaidErrors: string[];
  timings: Record<string, number>;
}

export interface FormatExecutionContext {
  baseOrigin: string;
  signal: AbortSignal;
  onStage?: ((stage: RenderStage) => void | Promise<void>) | undefined;
}

export interface OutputFormatHandler {
  readonly format: string;
  execute(
    prepared: PreparedDocument,
    context: FormatExecutionContext
  ): Promise<OutputArtifact>;
}

export class UnsupportedFormatError extends Error {
  readonly statusCode = 400;
  constructor(format: string) {
    super(`不支持的输出格式：${format}`);
    this.name = "UnsupportedFormatError";
  }
}

export class OutputFormatRegistry {
  private readonly handlers = new Map<string, OutputFormatHandler>();

  register(handler: OutputFormatHandler): void {
    this.handlers.set(handler.format, handler);
  }

  get(format: string): OutputFormatHandler {
    const handler = this.handlers.get(format);
    if (!handler) {
      throw new UnsupportedFormatError(format);
    }
    return handler;
  }

  listFormats(): string[] {
    return Array.from(this.handlers.keys());
  }
}
