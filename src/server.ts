/**
 * Fastify HTTP 服务工厂与路由定义：
 * - 提供系统探测 `/health`、`/health/live`、`/health/ready`；
 * - 提供元信息与主题目录 `/api/v1/capabilities`、`/api/v1/themes`、`/api/v1/themes/:themeId`；
 * - 提供同步直出 `/api/v1/render/pdf`、`/api/v1/render/preview-html`；
 * - `/renderer/*` 仅向本机回环请求提供（受严格 CSP 与路径越界保护）。
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXPORT_CONFIG_VERSION,
  defaultExportConfig,
  supportedPaperFormats
} from "@tidaltolabs/markdown-document/config";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import type { ServiceConfig } from "./config.js";
import { UnsupportedFormatError } from "./formats/output-format.js";
import {
  InvalidRenderParamsError,
  PayloadTooLargeError,
  RenderService,
  RenderTimeoutError
} from "./formats/render-service.js";
import { BrowserPool } from "./runtime/browser-pool.js";
import { ConcurrencyGate, QueueFullError } from "./runtime/concurrency-gate.js";
import {
  extractApiKeyFromHeaders,
  isAuthExemptPath,
  shouldWarnUnauthenticatedExpose,
  verifyApiKey
} from "./security/auth.js";
import { createImageResolver } from "./security/image-resolver.js";
import { isLoopbackAddress } from "./security/ssrf-guard.js";
import { ThemeRegistry, UnsupportedThemeError } from "./themes/theme-registry.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const compiledRendererDir = resolve(__dirname, "renderer");
const fallbackDistRendererDir = resolve(__dirname, "../dist/renderer");
const defaultRendererDir = existsSync(resolve(compiledRendererDir, "renderer.js"))
  ? compiledRendererDir
  : fallbackDistRendererDir;

const RENDERER_CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'";

const KATEX_MIME: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf"
};

export interface ServerDependencies {
  config: ServiceConfig;
  rendererDir?: string | undefined;
  pool?: BrowserPool | undefined;
  gate?: ConcurrencyGate | undefined;
  themes?: ThemeRegistry | undefined;
  logger?: boolean | undefined;
}

export interface CreatedServer {
  app: FastifyInstance;
  pool: BrowserPool;
  gate: ConcurrencyGate;
  themes: ThemeRegistry;
  renderService: RenderService;
  getLoopbackOrigin(): string;
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function formatServerTiming(timings: Record<string, number>, totalMs: number): string {
  const parts = Object.entries(timings).map(
    ([name, val]) => `${name.replace(/[^a-zA-Z0-9_-]/g, "-")};dur=${Math.max(0, val).toFixed(1)}`
  );
  parts.push(`total;dur=${Math.max(0, totalMs).toFixed(1)}`);
  return parts.join(", ");
}

export function createMorphdocServer(deps: ServerDependencies): CreatedServer {
  const { config } = deps;
  const rendererDir = deps.rendererDir ?? defaultRendererDir;
  const pool = deps.pool ?? new BrowserPool(config);
  const gate =
    deps.gate ?? new ConcurrencyGate(config.pdfConcurrency, config.pdfMaxQueue);
  const themes =
    deps.themes ??
    new ThemeRegistry({
      localThemesDir: config.localThemesDir,
      defaultThemeId: config.defaultThemeId,
      onWarning: (msg) => {
        if (deps.logger) app.log.warn(msg);
      }
    });
  const imageResolver = createImageResolver({
    policy: {
      enabled: config.remoteImageEnabled,
      allowlist: config.remoteImageAllowlist,
      allowPrivateIp: config.remoteImageAllowPrivateIp,
      timeoutMs: config.remoteImageTimeoutMs
    }
  });
  const renderService = new RenderService({
    config,
    themes,
    imageResolver,
    gate,
    pool
  });

  const app = Fastify({
    logger: deps.logger ?? false,
    bodyLimit: config.maxMarkdownBytes + 16 * 1024 * 1024
  });

  if (shouldWarnUnauthenticatedExpose(config)) {
    app.log.warn(
      `当前监听 ${config.host}:${config.port} 且未配置 API_KEY/API_KEYS，建议仅在内网受控网络中使用或配置 API_KEY 开启鉴权`
    );
  }

  function resolveBaseOrigin(): string {
    const addr = app.server.address();
    if (addr && typeof addr === "object") {
      return `http://127.0.0.1:${addr.port}`;
    }
    return `http://127.0.0.1:${config.port || 3000}`;
  }

  // 可选 CORS 支持
  if (config.corsOrigins.length > 0) {
    const allowAny = config.corsOrigins.includes("*");
    app.addHook("onRequest", async (request, reply) => {
      const origin = request.headers.origin;
      if (origin && (allowAny || config.corsOrigins.includes(origin))) {
        reply.header("Access-Control-Allow-Origin", allowAny ? "*" : origin);
        reply.header(
          "Access-Control-Allow-Headers",
          "Content-Type, Authorization, X-API-Key"
        );
        reply.header(
          "Access-Control-Allow-Methods",
          "GET, POST, DELETE, OPTIONS"
        );
      }
      if (request.method === "OPTIONS") {
        return reply.code(204).send();
      }
    });
  }

  // 类 vLLM 轻量 API Key 鉴权钩子
  if (config.apiKeys.length > 0) {
    app.addHook("onRequest", async (request, reply) => {
      const pathname = request.url.split("?", 1)[0] ?? "";
      if (isAuthExemptPath(pathname, config.authExemptHealth)) {
        return;
      }
      const candidate = extractApiKeyFromHeaders(request.headers);
      if (!verifyApiKey(candidate, config.apiKeys)) {
        return reply.code(401).send({
          code: 401,
          error: "UNAUTHORIZED",
          message: "缺少或无效的 API Key"
        });
      }
    });
  }

  const assetCache: { html?: string; js?: string } = {};

  async function loadRendererHtml(): Promise<string> {
    if (assetCache.html === undefined) {
      assetCache.html = await readFile(resolve(rendererDir, "index.html"), "utf-8");
    }
    return assetCache.html;
  }

  async function loadRendererJs(): Promise<string> {
    if (assetCache.js === undefined) {
      assetCache.js = await readFile(resolve(rendererDir, "renderer.js"), "utf-8");
    }
    return assetCache.js;
  }

  app.get("/health", async () => {
    const list = await themes.listThemes();
    return {
      status: "ok",
      service: "morphdoc-server",
      version: "0.1.0",
      browserReady: pool.isReady(),
      gate: gate.getStats(),
      themesCount: list.length,
      formats: renderService.formats.listFormats()
    };
  });

  app.get("/health/live", async () => ({
    status: "ok",
    service: "morphdoc-server"
  }));

  app.get("/health/ready", async (_request, reply) => {
    if (!pool.isReady()) {
      return reply.code(503).send({
        status: "not_ready",
        service: "morphdoc-server",
        browserReady: false
      });
    }
    return {
      status: "ok",
      service: "morphdoc-server",
      browserReady: true
    };
  });

  app.get("/api/v1/capabilities", async () => {
    const list = await themes.listThemes();
    return {
      service: "morphdoc-server",
      exportConfigVersion: EXPORT_CONFIG_VERSION,
      defaultExportConfig,
      supportedPaperFormats,
      formats: renderService.formats.listFormats(),
      themesCount: list.length,
      authEnabled: config.apiKeys.length > 0,
      limits: {
        maxMarkdownBytes: config.maxMarkdownBytes,
        pdfConcurrency: config.pdfConcurrency,
        pdfMaxQueue: config.pdfMaxQueue,
        pdfTimeoutMs: config.pdfTimeoutMs,
        remoteImageEnabled: config.remoteImageEnabled
      }
    };
  });

  app.get("/api/v1/themes", async () => ({
    themes: await themes.listThemes()
  }));

  app.get<{ Params: { themeId: string } }>(
    "/api/v1/themes/:themeId",
    async (request) => ({
      theme: await themes.getThemeSummary(request.params.themeId)
    })
  );

  // 回环限定的内部渲染资源挂载点
  app.get("/renderer/index.html", async (request, reply) => {
    if (!isLoopbackAddress(request.ip)) {
      return reply.code(403).send({ code: 403, message: "内部渲染资源仅允许本机回环访问" });
    }
    return reply
      .header("Content-Security-Policy", RENDERER_CSP)
      .type("text/html; charset=utf-8")
      .send(await loadRendererHtml());
  });

  app.get("/renderer/renderer.js", async (request, reply) => {
    if (!isLoopbackAddress(request.ip)) {
      return reply.code(403).send({ code: 403, message: "内部渲染资源仅允许本机回环访问" });
    }
    return reply
      .type("application/javascript; charset=utf-8")
      .send(await loadRendererJs());
  });

  app.get<{ Params: { "*": string } }>(
    "/renderer/katex/*",
    async (request, reply) => {
      if (!isLoopbackAddress(request.ip)) {
        return reply.code(403).send({ code: 403, message: "内部渲染资源仅允许本机回环访问" });
      }
      const rel = request.params["*"] ?? "";
      if (!rel || rel.includes("..") || rel.includes("\0") || rel.startsWith("/")) {
        return reply.code(403).send({ code: 403, message: "非法资源路径" });
      }
      const katexRoot = resolve(rendererDir, "katex");
      const target = resolve(katexRoot, rel);
      if (!target.startsWith(`${katexRoot}/`) && target !== katexRoot) {
        return reply.code(403).send({ code: 403, message: "非法资源路径" });
      }
      const contentType = KATEX_MIME[extname(target).toLowerCase()];
      if (!contentType || !existsSync(target)) {
        return reply.code(404).send({ code: 404, message: "未找到 KaTeX 资源" });
      }
      return reply.type(contentType).send(await readFile(target));
    }
  );

  app.get<{ Params: { "*": string } }>(
    "/renderer/assets/shared/*",
    async (request, reply) => {
      if (!isLoopbackAddress(request.ip)) {
        return reply.code(403).send({ code: 403, message: "内部渲染资源仅允许本机回环访问" });
      }
      const asset = await themes.readAsset("_shared", request.params["*"] ?? "");
      if (!asset) {
        return reply.code(404).send({ code: 404, message: "未找到共享主题资源" });
      }
      return reply.type(asset.contentType).send(asset.content);
    }
  );

  app.get<{ Params: { themeId: string; "*": string } }>(
    "/renderer/assets/themes/:themeId/*",
    async (request, reply) => {
      if (!isLoopbackAddress(request.ip)) {
        return reply.code(403).send({ code: 403, message: "内部渲染资源仅允许本机回环访问" });
      }
      const asset = await themes.readAsset(
        request.params.themeId,
        request.params["*"] ?? ""
      );
      if (!asset) {
        return reply.code(404).send({ code: 404, message: "未找到主题资源" });
      }
      return reply.type(asset.contentType).send(asset.content);
    }
  );

  app.post("/api/v1/render/pdf", async (request, reply) => {
    const reqAbort = new AbortController();
    reply.raw.once("close", () => {
      if (!reply.raw.writableEnded) {
        reqAbort.abort(new Error("客户端断开连接"));
      }
    });

    const outcome = await renderService.renderSync(
      "pdf",
      request.body ?? {},
      resolveBaseOrigin(),
      reqAbort.signal
    );
    const encodedName = encodeRfc5987(outcome.fileName);

    return reply
      .code(200)
      .header("Content-Type", outcome.contentType)
      .header(
        "Content-Disposition",
        `attachment; filename="document.pdf"; filename*=UTF-8''${encodedName}`
      )
      .header("Cache-Control", "no-store")
      .header("Server-Timing", formatServerTiming(outcome.timings, outcome.renderMs))
      .header("X-Page-Count", String(outcome.pageCount))
      .header("X-Body-Page-Count", String(outcome.bodyPageCount))
      .header("X-Render-Ms", String(outcome.renderMs))
      .header("X-Theme-Id", outcome.themeId)
      .header("X-Blocked-Requests", String(outcome.blockedRequests))
      .header("X-Diagnostics-Count", String(outcome.diagnostics.length))
      .send(outcome.data);
  });

  app.post("/api/v1/render/preview-html", async (request, reply) => {
    const reqAbort = new AbortController();
    reply.raw.once("close", () => {
      if (!reply.raw.writableEnded) {
        reqAbort.abort(new Error("客户端断开连接"));
      }
    });

    const outcome = await renderService.renderSync(
      "preview-html",
      request.body ?? {},
      resolveBaseOrigin(),
      reqAbort.signal
    );

    return reply.code(200).send({
      html: outcome.data.toString("utf-8"),
      pageCount: outcome.pageCount,
      bodyPageCount: outcome.bodyPageCount,
      themeId: outcome.themeId,
      renderMs: outcome.renderMs,
      blockedRequests: outcome.blockedRequests,
      warnings: outcome.warnings,
      diagnostics: outcome.diagnostics,
      echartsErrors: outcome.echartsErrors,
      mermaidErrors: outcome.mermaidErrors,
      timings: outcome.timings
    });
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({
        code: 400,
        error: "VALIDATION_ERROR",
        message: "请求参数校验失败",
        details: error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
      });
    }
    if (
      error instanceof UnsupportedThemeError ||
      error instanceof UnsupportedFormatError ||
      error instanceof InvalidRenderParamsError
    ) {
      return reply.code(400).send({
        code: 400,
        error: "BAD_REQUEST",
        message: error.message
      });
    }
    if (
      error instanceof PayloadTooLargeError ||
      (error as { statusCode?: number }).statusCode === 413
    ) {
      return reply.code(413).send({
        code: 413,
        error: "PAYLOAD_TOO_LARGE",
        message: (error as Error).message
      });
    }
    if (error instanceof QueueFullError) {
      return reply
        .code(429)
        .header("Retry-After", "5")
        .send({ code: 429, error: "QUEUE_FULL", message: error.message });
    }
    if (error instanceof RenderTimeoutError) {
      return reply.code(504).send({
        code: 504,
        error: "RENDER_TIMEOUT",
        message: error.message
      });
    }
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({
        code: statusCode,
        message: (error as Error).message
      });
    }
    try {
      app.log.error(error);
    } catch {
      // 忽略日志通道错误
    }
    return reply.code(500).send({
      code: 500,
      error: "INTERNAL_ERROR",
      message: "PDF 渲染服务内部异常"
    });
  });

  app.addHook("onClose", async () => {
    await pool.close();
  });

  return {
    app,
    pool,
    gate,
    themes,
    renderService,
    getLoopbackOrigin: resolveBaseOrigin
  };
}
