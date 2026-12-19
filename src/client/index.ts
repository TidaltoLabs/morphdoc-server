/**
 * `@tidaltolabs/morphdoc-server/client`
 * 零第三方依赖轻量 HTTP + SSE 客户端（基于标准 `fetch` 与 `ReadableStream`）。
 * 支持 Bearer / X-API-Key 鉴权、`AbortSignal` 与超时控制、`Server-Timing` 解析及 `Last-Event-ID` 断点续订。
 */
import {
  MORPHDOC_ENDPOINTS,
  parseServerTimingHeader,
  type CapabilitiesResponseDto,
  type CreateRenderJobRequestDto,
  type EChartsRenderRequestDto,
  type EChartsValidateRequestDto,
  type EChartsValidationResponseDto,
  type HealthResponseDto,
  type JobProgressEventDto,
  type MermaidRenderRequestDto,
  type MermaidValidateRequestDto,
  type MermaidValidationResponseDto,
  type MorphdocErrorCode,
  type PreviewHtmlResponseDto,
  type RenderDocumentRequestDto,
  type RenderExportRequestDto,
  type RenderJobRecordDto,
  type ServerTimingEntry,
  type ThemeSummaryDto
} from "../contracts/index.js";

/** 客户端请求异常（携带 HTTP 状态码、统一错误码、细节列表与重试建议秒数） */
export class MorphdocClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: MorphdocErrorCode,
    message: string,
    readonly details?: string[] | undefined,
    readonly capability?: unknown,
    readonly retryAfterSeconds?: number | undefined
  ) {
    super(message);
    this.name = "MorphdocClientError";
  }
}

/** 二进制响应产物（含响应头解析的元数据与 `Server-Timing`） */
export interface BinaryArtifactResponse {
  bytes: Uint8Array;
  contentType: string;
  headers: Headers;
  timings: ServerTimingEntry[];
}

/** 创建 MorphDoc 无头服务客户端配置 */
export interface MorphdocClientOptions {
  /** 服务根地址（例如 `http://127.0.0.1:8787`） */
  baseUrl: string;
  /** 可选 API 密钥 */
  apiKey?: string | undefined;
  /** 鉴权头格式：默认 `"bearer"`（`Authorization: Bearer <key>`），可选 `"x-api-key"` */
  authScheme?: "bearer" | "x-api-key" | undefined;
  /** 额外默认请求头 */
  headers?: Record<string, string> | undefined;
  /** 默认单次请求超时毫秒数（未传时不做额外限时） */
  timeoutMs?: number | undefined;
  /** 可选自定义 `fetch` 实现（用于测试或代理注入） */
  fetchImpl?: typeof fetch | undefined;
}

/** 单次请求可选参数 */
export interface RequestOptions {
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  headers?: Record<string, string> | undefined;
}

/** SSE 任务进度订阅参数 */
export interface SubscribeJobEventsOptions extends RequestOptions {
  lastEventId?: number | undefined;
}

function buildEffectiveSignal(
  outerSignal: AbortSignal | undefined,
  timeoutMs: number | undefined
): { signal?: AbortSignal | undefined; cleanup: () => void } {
  if (!timeoutMs || timeoutMs <= 0) {
    return { signal: outerSignal, cleanup: () => undefined };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`MorphDoc 请求超时（超过 ${timeoutMs} ms）`));
  }, timeoutMs);
  const cleanup = () => clearTimeout(timer);
  if (outerSignal) {
    if (outerSignal.aborted) {
      cleanup();
      controller.abort(outerSignal.reason);
    } else {
      const onAbort = () => controller.abort(outerSignal.reason);
      outerSignal.addEventListener("abort", onAbort, { once: true });
      return {
        signal: controller.signal,
        cleanup: () => {
          cleanup();
          outerSignal.removeEventListener("abort", onAbort);
        }
      };
    }
  }
  return { signal: controller.signal, cleanup };
}

async function parseErrorResponse(response: Response): Promise<MorphdocClientError> {
  const retryAfterRaw = response.headers.get("retry-after");
  const retryAfterParsed = retryAfterRaw ? Number(retryAfterRaw) : NaN;
  const retryAfterSeconds = Number.isFinite(retryAfterParsed) ? retryAfterParsed : undefined;

  let code: MorphdocErrorCode = `HTTP_${response.status}`;
  let message = response.statusText || `HTTP ${response.status}`;
  let details: string[] | undefined;
  let capability: unknown;

  const text = await response.text().catch(() => "");
  if (text) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (typeof parsed.error === "string" && parsed.error) {
        code = parsed.error;
      }
      if (typeof parsed.message === "string" && parsed.message) {
        message = parsed.message;
      }
      if (Array.isArray(parsed.details)) {
        details = parsed.details.map(String);
      }
      if ("capability" in parsed) {
        capability = parsed.capability;
      }
    } catch {
      message = text.slice(0, 500);
    }
  }
  return new MorphdocClientError(
    response.status,
    code,
    message,
    details,
    capability,
    retryAfterSeconds
  );
}

/** MorphDoc 无头渲染服务标准客户端 */
export interface MorphdocClient {
  getHealth(opts?: RequestOptions): Promise<HealthResponseDto>;
  getCapabilities(opts?: RequestOptions): Promise<CapabilitiesResponseDto>;
  listThemes(opts?: RequestOptions): Promise<ThemeSummaryDto[]>;
  getTheme(themeId: string, opts?: RequestOptions): Promise<ThemeSummaryDto>;
  getThemeCss(themeId: string, assetPrefix?: "/api" | "/api/v1", opts?: RequestOptions): Promise<string>;
  getThemeAsset(themeId: string, assetPath: string, opts?: RequestOptions): Promise<BinaryArtifactResponse>;
  getFontPackWebAsset(packId: string, packVersion: string, faceId: string, opts?: RequestOptions): Promise<BinaryArtifactResponse>;
  renderDocument(body: RenderDocumentRequestDto, opts?: RequestOptions): Promise<Record<string, unknown>>;
  validateMermaid(body: MermaidValidateRequestDto, opts?: RequestOptions): Promise<MermaidValidationResponseDto>;
  validateECharts(body: EChartsValidateRequestDto, opts?: RequestOptions): Promise<EChartsValidationResponseDto>;
  renderMermaid(body: MermaidRenderRequestDto, opts?: RequestOptions): Promise<BinaryArtifactResponse>;
  renderECharts(body: EChartsRenderRequestDto, opts?: RequestOptions): Promise<BinaryArtifactResponse>;
  renderPdf(body: RenderExportRequestDto, opts?: RequestOptions): Promise<BinaryArtifactResponse>;
  renderDocx(body: RenderExportRequestDto, opts?: RequestOptions): Promise<BinaryArtifactResponse>;
  renderPreviewHtml(body: RenderExportRequestDto, opts?: RequestOptions): Promise<PreviewHtmlResponseDto>;
  createJob(body: CreateRenderJobRequestDto, opts?: RequestOptions): Promise<RenderJobRecordDto>;
  getJob(jobId: string, opts?: RequestOptions): Promise<RenderJobRecordDto>;
  deleteJob(jobId: string, opts?: RequestOptions): Promise<RenderJobRecordDto>;
  downloadJobArtifact(jobId: string, consume?: boolean, opts?: RequestOptions): Promise<BinaryArtifactResponse>;
  subscribeJobEvents(jobId: string, opts?: SubscribeJobEventsOptions): AsyncGenerator<JobProgressEventDto, void, undefined>;
}

/** 创建 MorphDoc 无头渲染服务 HTTP/SSE 客户端 */
export function createMorphdocClient(options: MorphdocClientOptions): MorphdocClient {
  const baseUrl = options.baseUrl.replace(/\/+$/u, "");
  const fetcher = options.fetchImpl ?? fetch;
  const authScheme = options.authScheme ?? "bearer";

  function buildHeaders(extra?: Record<string, string>, jsonBody = false): Record<string, string> {
    const out: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.apiKey) {
      if (authScheme === "x-api-key") {
        out["x-api-key"] = options.apiKey;
      } else {
        out.authorization = `Bearer ${options.apiKey}`;
      }
    }
    if (jsonBody) {
      out["content-type"] = "application/json";
    }
    if (extra) {
      Object.assign(out, extra);
    }
    return out;
  }

  async function openFetch(
    method: string,
    path: string,
    body: unknown,
    opts?: RequestOptions,
    inheritDefaultTimeout = true
  ): Promise<{ response: Response; cleanup: () => void }> {
    const effectiveTimeout = inheritDefaultTimeout ? (opts?.timeoutMs ?? options.timeoutMs) : opts?.timeoutMs;
    const { signal, cleanup } = buildEffectiveSignal(opts?.signal, effectiveTimeout);
    try {
      const hasJsonBody = body !== undefined;
      const init: RequestInit = {
        method,
        headers: buildHeaders(opts?.headers, hasJsonBody)
      };
      if (signal) {
        init.signal = signal;
      }
      if (hasJsonBody) {
        init.body = JSON.stringify(body);
      }
      const response = await fetcher(`${baseUrl}${path}`, init);
      if (!response.ok) {
        throw await parseErrorResponse(response);
      }
      return { response, cleanup };
    } catch (err) {
      cleanup();
      throw err;
    }
  }

  async function fetchJson<T>(method: string, path: string, body?: unknown, opts?: RequestOptions): Promise<T> {
    const { response, cleanup } = await openFetch(method, path, body, opts);
    try {
      return (await response.json()) as T;
    } finally {
      cleanup();
    }
  }

  async function fetchBinary(method: string, path: string, body?: unknown, opts?: RequestOptions): Promise<BinaryArtifactResponse> {
    const { response, cleanup } = await openFetch(method, path, body, opts);
    try {
      const bytes = new Uint8Array(await response.arrayBuffer());
      return {
        bytes,
        contentType: response.headers.get("content-type") ?? "application/octet-stream",
        headers: response.headers,
        timings: parseServerTimingHeader(response.headers.get("server-timing"))
      };
    } finally {
      cleanup();
    }
  }

  function parseSseBlock(chunk: string): JobProgressEventDto | null {
    const dataLines: string[] = [];
    for (const rawLine of chunk.split("\n")) {
      if (!rawLine || rawLine.startsWith(":")) continue;
      if (rawLine.startsWith("data:")) {
        dataLines.push(rawLine.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return null;
    return JSON.parse(dataLines.join("\n")) as JobProgressEventDto;
  }

  async function* subscribeJobEvents(
    jobId: string,
    opts?: SubscribeJobEventsOptions
  ): AsyncGenerator<JobProgressEventDto, void, undefined> {
    const extraHeaders: Record<string, string> = {
      accept: "text/event-stream",
      ...(opts?.headers ?? {})
    };
    if (opts?.lastEventId !== undefined) {
      extraHeaders["last-event-id"] = String(opts.lastEventId);
    }
    // SSE 长连接默认不继承全局 HTTP timeoutMs，仅在调用方显式指定 opts.timeoutMs 时启用超时
    const { response, cleanup } = await openFetch(
      "GET",
      MORPHDOC_ENDPOINTS.jobEvents(jobId),
      undefined,
      { ...opts, headers: extraHeaders },
      false
    );
    if (!response.body) {
      cleanup();
      throw new MorphdocClientError(500, "INTERNAL_ERROR", "SSE 响应缺少流式响应体");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let pendingCr = false;
    function appendNormalized(rawText: string, flushTrailingCr = false): void {
      if (!rawText && !flushTrailingCr) return;
      let combined = pendingCr ? `\r${rawText}` : rawText;
      pendingCr = false;
      if (!flushTrailingCr && combined.endsWith("\r")) {
        // 暂留 Chunk 末尾孤立 `\r`，避免反向代理把 `\r\n\r\n` 切开后漏识别跨 Chunk 帧分隔符
        pendingCr = true;
        combined = combined.slice(0, -1);
      }
      buffer += combined.replace(/\r\n/gu, "\n").replace(/\r/gu, "\n");
    }
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        appendNormalized(decoder.decode(value, { stream: true }), false);
        let sepIndex = buffer.indexOf("\n\n");
        while (sepIndex >= 0) {
          const chunk = buffer.slice(0, sepIndex);
          buffer = buffer.slice(sepIndex + 2);
          sepIndex = buffer.indexOf("\n\n");
          const event = parseSseBlock(chunk);
          if (event) yield event;
        }
      }
      // 刷新解码器残余字节与暂留孤立 `\r`（兼容多帧残留及无尾空行 EOF 帧）
      appendNormalized(decoder.decode(), true);
      let sepIndex = buffer.indexOf("\n\n");
      while (sepIndex >= 0) {
        const chunk = buffer.slice(0, sepIndex);
        buffer = buffer.slice(sepIndex + 2);
        sepIndex = buffer.indexOf("\n\n");
        const event = parseSseBlock(chunk);
        if (event) yield event;
      }
      const tail = buffer.trim();
      if (tail) {
        const event = parseSseBlock(tail);
        if (event) yield event;
      }
    } finally {
      cleanup();
      await reader.cancel().catch(() => undefined);
      try {
        reader.releaseLock();
      } catch {
        // 忽略已释放锁的异常
      }
    }
  }

  return {
    getHealth: (opts) => fetchJson<HealthResponseDto>("GET", MORPHDOC_ENDPOINTS.health, undefined, opts),
    getCapabilities: (opts) => fetchJson<CapabilitiesResponseDto>("GET", MORPHDOC_ENDPOINTS.capabilities, undefined, opts),
    listThemes: async (opts) => (await fetchJson<{ themes: ThemeSummaryDto[] }>("GET", MORPHDOC_ENDPOINTS.themes, undefined, opts)).themes,
    getTheme: async (themeId, opts) => (await fetchJson<{ theme: ThemeSummaryDto }>("GET", MORPHDOC_ENDPOINTS.themeDetail(themeId), undefined, opts)).theme,
    getThemeCss: async (themeId, assetPrefix, opts) => {
      const suffix = assetPrefix ? `?assetPrefix=${encodeURIComponent(assetPrefix)}` : "";
      const { response, cleanup } = await openFetch("GET", `${MORPHDOC_ENDPOINTS.themeCss(themeId)}${suffix}`, undefined, opts);
      try {
        return await response.text();
      } finally {
        cleanup();
      }
    },
    getThemeAsset: (themeId, assetPath, opts) =>
      fetchBinary("GET", MORPHDOC_ENDPOINTS.themeAsset(themeId, assetPath), undefined, opts),
    getFontPackWebAsset: (packId, packVersion, faceId, opts) =>
      fetchBinary("GET", MORPHDOC_ENDPOINTS.fontPackWeb(packId, packVersion, faceId), undefined, opts),
    renderDocument: (body, opts) => fetchJson<Record<string, unknown>>("POST", MORPHDOC_ENDPOINTS.renderDocument, body, opts),
    validateMermaid: (body, opts) => fetchJson<MermaidValidationResponseDto>("POST", MORPHDOC_ENDPOINTS.validateMermaid, body, opts),
    validateECharts: (body, opts) => fetchJson<EChartsValidationResponseDto>("POST", MORPHDOC_ENDPOINTS.validateECharts, body, opts),
    renderMermaid: (body, opts) => fetchBinary("POST", MORPHDOC_ENDPOINTS.renderMermaid, body, opts),
    renderECharts: (body, opts) => fetchBinary("POST", MORPHDOC_ENDPOINTS.renderECharts, body, opts),
    renderPdf: (body, opts) => fetchBinary("POST", MORPHDOC_ENDPOINTS.renderPdf, body, opts),
    renderDocx: (body, opts) => fetchBinary("POST", MORPHDOC_ENDPOINTS.renderDocx, body, opts),
    renderPreviewHtml: (body, opts) => fetchJson<PreviewHtmlResponseDto>("POST", MORPHDOC_ENDPOINTS.renderPreviewHtml, body, opts),
    createJob: (body, opts) => fetchJson<RenderJobRecordDto>("POST", MORPHDOC_ENDPOINTS.jobs, body, opts),
    getJob: (jobId, opts) => fetchJson<RenderJobRecordDto>("GET", MORPHDOC_ENDPOINTS.jobDetail(jobId), undefined, opts),
    deleteJob: (jobId, opts) => fetchJson<RenderJobRecordDto>("DELETE", MORPHDOC_ENDPOINTS.jobDetail(jobId), undefined, opts),
    downloadJobArtifact: (jobId, consume, opts) => {
      const suffix = consume === undefined ? "" : `?consume=${consume ? "true" : "false"}`;
      return fetchBinary("GET", `${MORPHDOC_ENDPOINTS.jobArtifact(jobId)}${suffix}`, undefined, opts);
    },
    subscribeJobEvents
  };
}
