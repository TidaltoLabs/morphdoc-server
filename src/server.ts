/**
 * Fastify HTTP 服务工厂与路由定义：
 * - 提供系统探测 `/health`、`/health/live`、`/health/ready`；
 * - 提供元信息与主题目录 `/api/v1/capabilities`、`/api/v1/themes`、`/api/v1/themes/:themeId`；
 * - 提供同步直出 `/api/v1/render/pdf`、`/api/v1/render/preview-html`；
 * - `/renderer/*` 仅向本机回环请求提供（受严格 CSP 与路径越界保护）。
 */
import { existsSync, readFileSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXPORT_CONFIG_VERSION,
  defaultExportConfig,
  supportedPaperFormats
} from "@tidaltolabs/markdown-document/config";
import { PandocDocxConversionError } from "@tidaltolabs/markdown-docx/engine";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import {
  DOCX_HTML_MODES,
  HTML_DETAILS_MODES,
  HTML_RAW_MODES
} from "./contracts/index.js";
import { createStorageRuntime, type StorageRuntime } from "./adapters/factory.js";
import type { ServiceConfig } from "./config.js";
import { DocxRuntimeUnavailableError, DocxService } from "./formats/docx-service.js";
import { AssetService } from "./formats/asset-service.js";
import { UnsupportedFormatError } from "./formats/output-format.js";
import {
  InvalidRenderParamsError,
  PayloadTooLargeError,
  RenderService,
  RenderTimeoutError
} from "./formats/render-service.js";
import {
  AsyncJobCoordinator,
  JobArtifactGoneError,
  JobArtifactNotReadyError,
  JobNotFoundError,
  isTerminalJobStatus
} from "./jobs/job-coordinator.js";
import type { JobProgressEvent } from "./ports/event-bus.js";
import { ArtifactCapacityError } from "./ports/artifact-store.js";
import { JobStoreFullError } from "./ports/job-store.js";
import { BrowserPool } from "./runtime/browser-pool.js";
import { ConcurrencyGate, QueueFullError } from "./runtime/concurrency-gate.js";
import {
  extractApiKeyFromHeaders,
  isAuthExemptPath,
  shouldWarnUnauthenticatedExpose,
  verifyApiKey
} from "./security/auth.js";
import {
  MAXIMUM_TOTAL_IMAGE_BYTES,
  createImageResolver
} from "./security/image-resolver.js";
import { isLoopbackAddress } from "./security/ssrf-guard.js";
import {
  ThemeAssetForbiddenError,
  ThemeAssetNotFoundError,
  ThemeRegistry,
  UnsupportedThemeError
} from "./themes/theme-registry.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const compiledRendererDir = resolve(__dirname, "renderer");
const fallbackDistRendererDir = resolve(__dirname, "../dist/renderer");
const defaultRendererDir = existsSync(resolve(compiledRendererDir, "renderer.js"))
  ? compiledRendererDir
  : fallbackDistRendererDir;
const packageVersion = (() => {
  try {
    const pkgPath = existsSync(resolve(__dirname, "../package.json"))
      ? resolve(__dirname, "../package.json")
      : resolve(__dirname, "../../package.json");
    const parsed = JSON.parse(readFileSync(pkgPath, "utf-8")) as { version?: string };
    return parsed.version || "0.9.2";
  } catch {
    return "0.9.2";
  }
})();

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
  docxService?: DocxService | undefined;
  assetService?: AssetService | undefined;
  storage?: StorageRuntime | undefined;
  logger?: boolean | undefined;
}

export interface CreatedServer {
  app: FastifyInstance;
  pool: BrowserPool;
  gate: ConcurrencyGate;
  themes: ThemeRegistry;
  docxService: DocxService;
  assetService: AssetService;
  renderService: RenderService;
  jobs: AsyncJobCoordinator;
  storage: StorageRuntime;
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

  // 先初始化 Fastify 实例，确保 ThemeRegistry 告警回调可安全访问 app.log
  const app = Fastify({
    logger: deps.logger ?? false,
    bodyLimit:
      config.maxMarkdownBytes +
      Math.ceil((MAXIMUM_TOTAL_IMAGE_BYTES * 4) / 3) +
      2 * 1024 * 1024
  });

  const pool = deps.pool ?? new BrowserPool(config);
  const gate =
    deps.gate ?? new ConcurrencyGate(config.pdfConcurrency, config.pdfMaxQueue);
  const themes =
    deps.themes ??
    new ThemeRegistry({
      localThemesDir: config.localThemesDir,
      fontPackRoot: config.fontPackRoot,
      defaultThemeId: config.defaultThemeId,
      onWarning: (msg) => {
        if (deps.logger) app.log.warn(msg);
      }
    });
  const imageResolver = createImageResolver({
    userAgent: `morphdoc-server/${packageVersion}`,
    policy: {
      enabled: config.remoteImageEnabled,
      allowlist: config.remoteImageAllowlist,
      allowPrivateIp: config.remoteImageAllowPrivateIp,
      timeoutMs: config.remoteImageTimeoutMs
    }
  });
  const docxService =
    deps.docxService ??
    new DocxService({
      config,
      themes,
      pool
    });
  const assetService =
    deps.assetService ??
    new AssetService({
      config,
      gate,
      pool
    });
  const renderService = new RenderService({
    config,
    themes,
    imageResolver,
    gate,
    pool,
    docxService
  });
  const storage = deps.storage ?? createStorageRuntime(config);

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

  const jobs = new AsyncJobCoordinator({
    config,
    themes,
    gate,
    renderService,
    jobStore: storage.jobStore,
    artifactStore: storage.artifactStore,
    eventBus: storage.eventBus,
    getBaseOrigin: resolveBaseOrigin
  });

  // 可选 CORS 支持
  if (config.corsOrigins.length > 0) {
    const allowAny = config.corsOrigins.includes("*");
    app.addHook("onRequest", async (request, reply) => {
      const origin = request.headers.origin;
      if (origin && (allowAny || config.corsOrigins.includes(origin))) {
        reply.header("Access-Control-Allow-Origin", allowAny ? "*" : origin);
        reply.header(
          "Access-Control-Allow-Headers",
          "Content-Type, Authorization, X-API-Key, Last-Event-ID"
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
      version: packageVersion,
      browserState: pool.getState(),
      browserReady: pool.isReadyForTraffic(),
      gate: gate.getStats(),
      themesCount: list.length,
      formats: renderService.formats.listFormats(),
      asyncJobs: {
        jobStoreDriver: config.jobStoreDriver,
        artifactStoreDriver: config.artifactStoreDriver,
        activeOrRetainedJobs: await storage.jobStore.count()
      }
    };
  });

  app.get("/health/live", async () => ({
    status: "ok",
    service: "morphdoc-server"
  }));

  app.get("/health/ready", async (_request, reply) => {
    const browserState = pool.getState();
    const ready = pool.isReadyForTraffic();
    if (!ready) {
      return reply.code(503).send({
        status: "not_ready",
        service: "morphdoc-server",
        browserState,
        browserReady: false
      });
    }
    return {
      status: "ok",
      service: "morphdoc-server",
      browserState,
      browserReady: true
    };
  });

  app.get("/api/v1/capabilities", async () => {
    const [list, docx] = await Promise.all([
      themes.listThemes(),
      docxService.getCapability()
    ]);
    return {
      service: "morphdoc-server",
      exportConfigVersion: EXPORT_CONFIG_VERSION,
      defaultExportConfig,
      supportedPaperFormats,
      formats: renderService.formats.listFormats(),
      docx,
      html: {
        rawModes: [...HTML_RAW_MODES],
        detailsModes: [...HTML_DETAILS_MODES],
        docxHtmlModes: [...DOCX_HTML_MODES]
      },
      assets: assetService.getCapabilities(),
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

  app.get<{ Params: { themeId: string }; Querystring: { assetPrefix?: string } }>(
    "/api/v1/themes/:themeId/css",
    async (request, reply) => {
      const prefix = request.query?.assetPrefix === "/api" ? "/api" : "/api/v1";
      try {
        const bundle = await themes.resolveThemeBundle(request.params.themeId, {
          assetMode: "public",
          apiPrefix: prefix
        });
        return reply
          .header("Content-Type", "text/css; charset=utf-8")
          .header("Cache-Control", "public, max-age=300")
          .send(bundle.css);
      } catch (error) {
        if (error instanceof UnsupportedThemeError) {
          return reply.code(404).send({
            code: 404,
            error: "THEME_NOT_FOUND",
            message: "未找到指定主题"
          });
        }
        throw error;
      }
    }
  );

  app.get<{ Params: { themeId: string; "*": string } }>(
    "/api/v1/themes/:themeId/assets/*",
    async (request, reply) => {
      const asset = await themes.readAsset(
        request.params.themeId,
        request.params["*"] ?? ""
      );
      if (!asset) {
        return reply.code(404).send({
          code: 404,
          error: "THEME_NOT_FOUND",
          message: "未找到指定主题或资源"
        });
      }
      return reply
        .header("Content-Type", asset.contentType)
        .header("Cache-Control", "public, max-age=300")
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .header("X-Content-Type-Options", "nosniff")
        .send(asset.content);
    }
  );

  async function replyWithFontPackWebAsset(
    packId: string,
    packVersion: string,
    faceId: string,
    reply: import("fastify").FastifyReply
  ) {
    const asset = await themes.readFontPackWebAsset(packId, packVersion, faceId);
    if (!asset) {
      return reply.code(404).send({
        code: 404,
        error: "FONT_PACK_ASSET_NOT_FOUND",
        message: "未找到受校验字体包资源"
      });
    }
    return reply
      .header("Content-Type", asset.contentType)
      .header("Cache-Control", "public, max-age=31536000, immutable")
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      .header("X-Content-Type-Options", "nosniff")
      .header("ETag", `"${asset.sha256}"`)
      .send(asset.content);
  }

  app.get<{
    Params: {
      packId: string;
      packVersion: string;
      faceId: string;
    };
  }>(
    "/api/v1/font-packs/:packId/:packVersion/:faceId/web",
    async (request, reply) =>
      replyWithFontPackWebAsset(
        request.params.packId,
        request.params.packVersion,
        request.params.faceId,
        reply
      )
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
      if (
        !rel ||
        isAbsolute(rel) ||
        rel.includes("\0") ||
        rel.split(/[\\/]/).includes("..")
      ) {
        return reply.code(403).send({ code: 403, message: "非法资源路径" });
      }
      const katexDir = resolve(rendererDir, "katex");
      let realKatexRoot: string;
      try {
        realKatexRoot = await realpath(katexDir);
      } catch {
        return reply.code(404).send({ code: 404, message: "未找到 KaTeX 资源" });
      }
      const target = resolve(realKatexRoot, rel);
      const targetRel = relative(realKatexRoot, target);
      if (targetRel.startsWith(`..${sep}`) || targetRel === ".." || isAbsolute(targetRel)) {
        return reply.code(403).send({ code: 403, message: "非法资源路径" });
      }
      const contentType = KATEX_MIME[extname(target).toLowerCase()];
      if (!contentType) {
        return reply.code(403).send({ code: 403, message: "不支持的资源文件类型" });
      }
      let realTarget: string;
      try {
        realTarget = await realpath(target);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          return reply.code(404).send({ code: 404, message: "未找到 KaTeX 资源" });
        }
        throw err;
      }
      const realRel = relative(realKatexRoot, realTarget);
      if (realRel.startsWith(`..${sep}`) || realRel === ".." || isAbsolute(realRel)) {
        return reply.code(403).send({ code: 403, message: "非法资源符号链接" });
      }
      const targetStat = await stat(realTarget);
      if (!targetStat.isFile()) {
        return reply.code(404).send({ code: 404, message: "未找到 KaTeX 资源" });
      }
      return reply.type(contentType).send(await readFile(realTarget));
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

  app.get<{
    Params: {
      packId: string;
      packVersion: string;
      faceId: string;
    };
  }>(
    "/renderer/assets/font-packs/:packId/:packVersion/:faceId/web",
    async (request, reply) => {
      if (!isLoopbackAddress(request.ip)) {
        return reply.code(403).send({ code: 403, message: "内部字体包资源仅允许本机回环访问" });
      }
      return replyWithFontPackWebAsset(
        request.params.packId,
        request.params.packVersion,
        request.params.faceId,
        reply
      );
    }
  );

  app.post("/api/v1/render/document", async (request, reply) => {
    const reqAbort = new AbortController();
    reply.raw.once("close", () => {
      if (!reply.raw.writableEnded) {
        reqAbort.abort(new Error("客户端断开连接"));
      }
    });
    const rendered = await renderService.renderDocument(
      request.body ?? {},
      reqAbort.signal
    );
    return reply.code(200).send(rendered);
  });

  app.post("/api/v1/validate/mermaid", async (request, reply) => {
    const result = assetService.validateMermaid(request.body ?? {});
    return reply.code(200).send(result);
  });

  app.post("/api/v1/validate/echarts", async (request, reply) => {
    const result = assetService.validateECharts(request.body ?? {});
    return reply.code(200).send(result);
  });

  app.post("/api/v1/render/mermaid", async (request, reply) => {
    const reqAbort = new AbortController();
    reply.raw.once("close", () => {
      if (!reply.raw.writableEnded) {
        reqAbort.abort(new Error("客户端断开连接"));
      }
    });

    const outcome = await assetService.renderMermaid(
      request.body ?? {},
      resolveBaseOrigin(),
      reqAbort.signal
    );
    const encodedName = encodeRfc5987(outcome.fileName);

    const builder = reply
      .code(200)
      .header("Content-Type", outcome.contentType)
      .header(
        "Content-Disposition",
        `inline; filename="mermaid.${outcome.format}"; filename*=UTF-8''${encodedName}`
      )
      .header("Cache-Control", "no-store")
      .header("Server-Timing", formatServerTiming(outcome.timings, outcome.renderMs))
      .header("X-Image-Width", String(outcome.width))
      .header("X-Image-Height", String(outcome.height))
      .header("X-Image-Scale", String(outcome.scale))
      .header("X-Asset-Format", outcome.format)
      .header("X-Theme-Id", outcome.theme)
      .header("X-Render-Ms", String(outcome.renderMs))
      .header("X-Blocked-Requests", String(outcome.blockedRequests));

    if (outcome.layoutUsed) {
      builder.header("X-Layout-Used", outcome.layoutUsed);
    }
    return builder.send(outcome.data);
  });

  app.post("/api/v1/render/echarts", async (request, reply) => {
    const reqAbort = new AbortController();
    reply.raw.once("close", () => {
      if (!reply.raw.writableEnded) {
        reqAbort.abort(new Error("客户端断开连接"));
      }
    });

    const outcome = await assetService.renderECharts(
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
        `inline; filename="echarts.${outcome.format}"; filename*=UTF-8''${encodedName}`
      )
      .header("Cache-Control", "no-store")
      .header("Server-Timing", formatServerTiming(outcome.timings, outcome.renderMs))
      .header("X-Image-Width", String(outcome.width))
      .header("X-Image-Height", String(outcome.height))
      .header("X-Image-Scale", String(outcome.scale))
      .header("X-Asset-Format", outcome.format)
      .header("X-Theme-Id", outcome.theme)
      .header("X-Render-Ms", String(outcome.renderMs))
      .header("X-Blocked-Requests", String(outcome.blockedRequests))
      .send(outcome.data);
  });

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
      .header("X-Html-Diagnostics-Count", String(outcome.htmlDiagnosticsSummary.total))
      .header("X-Html-Blocked-Count", String(outcome.htmlDiagnosticsSummary.blockedTotal))
      .header("X-Echarts-Error-Count", String(outcome.echartsErrors.length))
      .header("X-Mermaid-Error-Count", String(outcome.mermaidErrors.length))
      .send(outcome.data);
  });

  app.post("/api/v1/render/docx", async (request, reply) => {
    const reqAbort = new AbortController();
    reply.raw.once("close", () => {
      if (!reply.raw.writableEnded) {
        reqAbort.abort(new Error("客户端断开连接"));
      }
    });

    const outcome = await renderService.renderSync(
      "docx",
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
        `attachment; filename="document.docx"; filename*=UTF-8''${encodedName}`
      )
      .header("Cache-Control", "no-store")
      .header("Server-Timing", formatServerTiming(outcome.timings, outcome.renderMs))
      .header("X-Render-Ms", String(outcome.renderMs))
      .header("X-Theme-Id", outcome.themeId)
      .header("X-Blocked-Requests", String(outcome.blockedRequests))
      .header("X-Docx-Warning-Count", String(outcome.warnings.length))
      .header("X-Html-Diagnostics-Count", String(outcome.htmlDiagnosticsSummary.total))
      .header("X-Html-Blocked-Count", String(outcome.htmlDiagnosticsSummary.blockedTotal))
      .header("X-Echarts-Error-Count", String(outcome.echartsErrors.length))
      .header("X-Mermaid-Error-Count", String(outcome.mermaidErrors.length))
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
      htmlDiagnostics: outcome.htmlDiagnostics,
      htmlDiagnosticsSummary: outcome.htmlDiagnosticsSummary,
      echartsErrors: outcome.echartsErrors,
      mermaidErrors: outcome.mermaidErrors,
      timings: outcome.timings
    });
  });

  // 异步渲染任务接口
  app.post("/api/v1/jobs", async (request, reply) => {
    const job = await jobs.submit(request.body ?? {});
    return reply
      .code(202)
      .header("Location", `/api/v1/jobs/${job.jobId}`)
      .send(job);
  });

  app.get<{ Params: { jobId: string } }>(
    "/api/v1/jobs/:jobId",
    async (request) => jobs.getJob(request.params.jobId)
  );

  app.get<{ Params: { jobId: string } }>(
    "/api/v1/jobs/:jobId/events",
    async (request, reply) => {
      // 1. 先检查任务是否存在，404 走标准 JSON 错误分支后再劫持响应流
      await jobs.getJob(request.params.jobId);

      const lastEventIdHeader = request.headers["last-event-id"];
      const parsedAfterSeq =
        typeof lastEventIdHeader === "string"
          ? Number.parseInt(lastEventIdHeader.trim(), 10)
          : Number.NaN;
      let lastSentSeq =
        Number.isInteger(parsedAfterSeq) && parsedAfterSeq >= 0 ? parsedAfterSeq : -1;

      // 2. 先劫持并输出响应头、声明心跳变量与 cleanup，杜绝 TDZ 与 headers-sent 竞态
      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no"
      });

      let cleaned = false;
      let replaying = true;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let unsubscribe = () => {};
      const pendingLive: JobProgressEvent[] = [];

      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (heartbeat !== null) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        unsubscribe();
      };

      const writeEvent = (ev: JobProgressEvent): boolean => {
        if (cleaned || reply.raw.destroyed || reply.raw.writableEnded) {
          return false;
        }
        if (ev.seq <= lastSentSeq) {
          return false;
        }
        lastSentSeq = ev.seq;
        reply.raw.write(
          `id: ${ev.seq}\nevent: job_progress\ndata: ${JSON.stringify(ev)}\n\n`
        );
        if (isTerminalJobStatus(ev.status)) {
          cleanup();
          reply.raw.end();
          return true;
        }
        return false;
      };

      request.raw.once("close", cleanup);

      // 3. 回放期间先将实时事件暂存队列，确保严格按 seq 去重且不乱序
      let subscription;
      try {
        subscription = await jobs.subscribeEvents(request.params.jobId, (event) => {
          if (replaying) {
            pendingLive.push(event);
            return;
          }
          writeEvent(event);
        });
      } catch (err) {
        cleanup();
        if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
        throw err;
      }

      unsubscribe = subscription.unsubscribe;
      if (cleaned || request.raw.destroyed) {
        cleanup();
        return;
      }

      const { record, history } = subscription;
      if (history.length > 0) {
        for (const ev of history) {
          if (writeEvent(ev)) {
            return;
          }
        }
      } else if (lastSentSeq < 0 && !reply.raw.destroyed && !reply.raw.writableEnded) {
        lastSentSeq = 0;
        const snapshot = {
          seq: 0,
          jobId: record.jobId,
          status: record.status,
          stage: record.stage,
          progress: record.progress,
          message: record.message,
          timestamp: record.updatedAt
        };
        reply.raw.write(
          `id: 0\nevent: job_progress\ndata: ${JSON.stringify(snapshot)}\n\n`
        );
      }

      // 刷出订阅与回放窗口期积累的实时事件
      pendingLive.sort((a, b) => a.seq - b.seq);
      for (const liveEv of pendingLive) {
        if (writeEvent(liveEv)) {
          return;
        }
      }
      pendingLive.length = 0;
      replaying = false;

      if (isTerminalJobStatus(record.status)) {
        cleanup();
        if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
        return;
      }

      heartbeat = setInterval(() => {
        if (!reply.raw.destroyed && !reply.raw.writableEnded) {
          reply.raw.write(": heartbeat\n\n");
        }
      }, 15_000);
      heartbeat.unref();
    }
  );

  app.get<{ Params: { jobId: string }; Querystring: { consume?: string } }>(
    "/api/v1/jobs/:jobId/artifact",
    async (request, reply) => {
      const consumeQuery = request.query?.consume;
      const consumeOverride =
        consumeQuery === "true" || consumeQuery === "1"
          ? true
          : consumeQuery === "false" || consumeQuery === "0"
            ? false
            : undefined;
      const { record, entry, data } = await jobs.consumeArtifact(
        request.params.jobId,
        consumeOverride
      );
      const encodedName = encodeRfc5987(entry.fileName);
      const summary = record.artifact;
      const asciiFallback = entry.contentType.includes("html")
        ? "document.html"
        : entry.contentType.includes("wordprocessingml")
          ? "document.docx"
          : "document.pdf";

      return reply
        .code(200)
        .header("Content-Type", entry.contentType)
        .header(
          "Content-Disposition",
          `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`
        )
        .header("Cache-Control", "no-store")
        .header("X-Job-Id", record.jobId)
        .header("X-Page-Count", String(summary?.pageCount ?? 1))
        .header(
          "X-Body-Page-Count",
          String(summary?.bodyPageCount ?? summary?.pageCount ?? 1)
        )
        .header("X-Render-Ms", String(summary?.renderMs ?? 0))
        .header("X-Theme-Id", summary?.themeId ?? config.defaultThemeId)
        .header("X-Blocked-Requests", String(summary?.blockedRequests ?? 0))
        .send(data);
    }
  );

  app.delete<{ Params: { jobId: string } }>(
    "/api/v1/jobs/:jobId",
    async (request) => jobs.cancelOrDelete(request.params.jobId)
  );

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
    if (error instanceof ThemeAssetForbiddenError) {
      return reply.code(403).send({
        code: 403,
        error: "FORBIDDEN",
        message: error.message
      });
    }
    if (error instanceof JobNotFoundError || error instanceof ThemeAssetNotFoundError) {
      return reply.code(404).send({
        code: 404,
        error: error instanceof JobNotFoundError ? "JOB_NOT_FOUND" : "NOT_FOUND",
        message: error.message
      });
    }
    if (error instanceof JobArtifactNotReadyError) {
      return reply.code(409).send({
        code: 409,
        error: "ARTIFACT_NOT_READY",
        message: error.message
      });
    }
    if (error instanceof JobArtifactGoneError) {
      return reply.code(410).send({
        code: 410,
        error: "ARTIFACT_GONE",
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
    if (error instanceof QueueFullError || error instanceof JobStoreFullError) {
      return reply
        .code(429)
        .header("Retry-After", "5")
        .send({ code: 429, error: "QUEUE_FULL", message: error.message });
    }
    if (error instanceof ArtifactCapacityError) {
      return reply.code(507).send({
        code: 507,
        error: "ARTIFACT_CAPACITY_EXCEEDED",
        message: error.message
      });
    }
    if (error instanceof DocxRuntimeUnavailableError) {
      return reply.code(503).send({
        code: 503,
        error: error.code,
        capability: error.capability,
        message: error.message
      });
    }
    if (error instanceof PandocDocxConversionError) {
      const code = error.code === "DOCX_RENDER_TIMEOUT" ? 504 : error.code === "DOCX_RUNTIME_NOT_FOUND" ? 503 : 500;
      return reply.code(code).send({
        code,
        error: error.code,
        message: error.message
      });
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
    await jobs.close();
    await pool.close();
  });

  return {
    app,
    pool,
    gate,
    themes,
    docxService,
    assetService,
    renderService,
    jobs,
    storage,
    getLoopbackOrigin: resolveBaseOrigin
  };
}
