import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { zipSync } from "fflate";
import {
  DOCX_MIME_TYPE,
  DOCX_PANDOC_VERSION
} from "@tidaltolabs/markdown-docx/config";
import {
  BrowserPool,
  DocxService,
  ThemeRegistry,
  createMorphdocServer,
  loadConfig,
  type CreatedServer
} from "../src/index.js";

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("M04 Library 导出、PDF 增强与可选 DOCX 格式流水线测试", () => {
  let ctxNoPandoc: CreatedServer;
  let baseUrlNoPandoc = "";

  beforeAll(async () => {
    const config = loadConfig({
      HOST: "127.0.0.1",
      PORT: "0",
      PDF_CONCURRENCY: "1",
      PDF_MAX_QUEUE: "2",
      PDF_TIMEOUT_MS: "60000"
    });
    const fakeMissingRuntime = {
      probe: async () => ({
        capability: {
          format: "docx" as const,
          status: "not-found" as const,
          expectedVersion: DOCX_PANDOC_VERSION,
          message: "未找到测试环境 Pandoc"
        }
      })
    };
    const themes = new ThemeRegistry({ defaultThemeId: config.defaultThemeId });
    const pool = new BrowserPool(config);
    const docxSvc = new DocxService({
      config,
      themes,
      pool,
      pandocRuntime: fakeMissingRuntime
    });

    ctxNoPandoc = createMorphdocServer({
      config,
      logger: false,
      themes,
      pool,
      docxService: docxSvc
    });
    await ctxNoPandoc.app.listen({ host: "127.0.0.1", port: 0 });
    baseUrlNoPandoc = ctxNoPandoc.getLoopbackOrigin();
  });

  afterAll(async () => {
    await ctxNoPandoc.app.close();
  });

  it("支持 PDF extraCss 注入并返回 ECharts/Mermaid 错误计数头", async () => {
    const resp = await fetch(`${baseUrlNoPandoc}/api/v1/render/pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: "# 样式注入测试\n\n正文字段。",
        theme: "slate",
        extraCss: "#write h1 { letter-spacing: 2px; }"
      })
    });
    expect(resp.status).toBe(200);
    expect(resp.headers.get("x-echarts-error-count")).toBe("0");
    expect(resp.headers.get("x-mermaid-error-count")).toBe("0");
    const buf = Buffer.from(await resp.arrayBuffer());
    expect(buf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("未安装 Pandoc 时 /api/v1/capabilities 准确上报且 /api/v1/render/docx 优雅返回 503", async () => {
    const capResp = await fetch(`${baseUrlNoPandoc}/api/v1/capabilities`);
    expect(capResp.status).toBe(200);
    const cap = (await capResp.json()) as {
      formats: string[];
      docx: { format: string; status: string };
    };
    expect(cap.formats).toContain("docx");
    expect(cap.docx.format).toBe("docx");
    expect(cap.docx.status).toBe("not-found");

    const docxResp = await fetch(`${baseUrlNoPandoc}/api/v1/render/docx`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: "# 无 Pandoc 降级测试",
        theme: "slate"
      })
    });
    expect(docxResp.status).toBe(503);
    const errJson = (await docxResp.json()) as { error: string };
    expect(errJson.error).toBe("DOCX_RUNTIME_UNAVAILABLE");

    // 异步 DOCX 任务也应在启动后立即流转至 failed 并记录 DOCX_RUNTIME_UNAVAILABLE
    const jobResp = await fetch(`${baseUrlNoPandoc}/api/v1/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: "# 异步无 Pandoc 测试",
        format: "docx",
        theme: "slate"
      })
    });
    expect(jobResp.status).toBe(202);
    const { jobId } = (await jobResp.json()) as { jobId: string };
    const sseResp = await fetch(`${baseUrlNoPandoc}/api/v1/jobs/${jobId}/events`);
    const sseText = await sseResp.text();
    expect(sseText).toContain('"status":"failed"');
    const detail = (await (await fetch(`${baseUrlNoPandoc}/api/v1/jobs/${jobId}`)).json()) as {
      error?: { code: string };
    };
    expect(detail.error?.code).toBe("DOCX_RUNTIME_UNAVAILABLE");
  });

  it("当 Pandoc 可用时执行真实 Chromium 样式探测+媒体截图并生成 DOCX 同步/异步产物", async () => {
    const config = loadConfig({
      HOST: "127.0.0.1",
      PORT: "0",
      PDF_CONCURRENCY: "1",
      PDF_MAX_QUEUE: "2",
      PDF_TIMEOUT_MS: "60000"
    });
    const fakeZip = zipSync({
      "[Content_Types].xml": new TextEncoder().encode("<Types/>"),
      "word/document.xml": new TextEncoder().encode("<w:document/>")
    });

    const capturedInputs: Array<{
      themeId: string;
      mediaCount: number;
      tableCount: number;
    }> = [];

    const themes = new ThemeRegistry({ defaultThemeId: config.defaultThemeId });
    const pool = new BrowserPool(config);
    const docxSvc = new DocxService({
      config,
      themes,
      pool,
      pandocRuntime: {
        probe: async () => ({
          capability: {
            format: "docx",
            status: "available",
            expectedVersion: DOCX_PANDOC_VERSION,
            detectedVersion: DOCX_PANDOC_VERSION
          },
          executablePath: "/usr/local/bin/pandoc"
        })
      },
      pandocConverter: {
        convert: async (input) => {
          capturedInputs.push({
            themeId: input.theme.id,
            mediaCount: input.media.resources.length,
            tableCount: input.media.documentLayout?.tables.length ?? 0
          });
          return {
            docx: fakeZip,
            templateFingerprint: "mock-fp",
            templateCacheKey: "mock-key",
            validation: {
              templateFingerprint: "mock-fp",
              styleIds: ["Normal", "Heading1"],
              missingStyleIds: [],
              pageSizeTwips: { width: 11906, height: 16838 },
              marginsTwips: {
                top: 1440,
                right: 1440,
                bottom: 1440,
                left: 1440,
                header: 720,
                footer: 720,
                gutter: 0
              }
            },
            timings: {
              referenceMs: 1,
              pandocMs: 2,
              validationMs: 1
            }
          };
        }
      }
    });

    const srv = createMorphdocServer({
      config,
      logger: false,
      themes,
      pool,
      docxService: docxSvc
    });
    await srv.app.listen({ host: "127.0.0.1", port: 0 });
    const url = srv.getLoopbackOrigin();

    try {
      const syncResp = await fetch(`${url}/api/v1/render/docx`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          markdown:
            "# DOCX 集成测试\n\n包含图片、表格和代码：\n\n![示例](./img.png)\n\n| 列A | 列B |\n| --- | --- |\n| 1 | 2 |\n",
          theme: "formal-report",
          fileName: "年度总结.md",
          resources: [{ path: "img.png", data: TINY_PNG_BASE64 }]
        })
      });
      expect(syncResp.status).toBe(200);
      expect(syncResp.headers.get("content-type")).toBe(DOCX_MIME_TYPE);
      expect(syncResp.headers.get("content-disposition")).toContain(
        encodeURIComponent("年度总结.docx")
      );
      expect(syncResp.headers.get("x-echarts-error-count")).toBe("0");
      expect(syncResp.headers.get("x-mermaid-error-count")).toBe("0");
      const docxBytes = Buffer.from(await syncResp.arrayBuffer());
      expect(docxBytes.subarray(0, 2).toString("ascii")).toBe("PK");

      expect(capturedInputs[0]).toEqual({
        themeId: "formal-report",
        mediaCount: 1,
        tableCount: 1
      });

      // 第二次走异步任务，命中 ThemeStyleSnapshotCache 并生成可下载 .docx
      const asyncResp = await fetch(`${url}/api/v1/jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          markdown: "# 异步 DOCX",
          format: "docx",
          theme: "formal-report",
          fileName: "异步报告.md",
          consumeOnce: true
        })
      });
      expect(asyncResp.status).toBe(202);
      const { jobId } = (await asyncResp.json()) as { jobId: string };
      const sseResp = await fetch(`${url}/api/v1/jobs/${jobId}/events`);
      expect(await sseResp.text()).toContain('"status":"completed"');

      const artResp = await fetch(`${url}/api/v1/jobs/${jobId}/artifact`);
      expect(artResp.status).toBe(200);
      expect(artResp.headers.get("content-type")).toBe(DOCX_MIME_TYPE);
      expect(artResp.headers.get("content-disposition")).toContain('filename="document.docx"');
      const asyncBytes = Buffer.from(await artResp.arrayBuffer());
      expect(asyncBytes.subarray(0, 2).toString("ascii")).toBe("PK");
    } finally {
      await srv.app.close();
    }
  });

  it("支持加载受校验字体包（FONT_PACK_ROOT），注入 WOFF2 @font-face 并拒绝篡改包", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "morphdoc-fp-test-"));
    try {
      const sha = (data: Uint8Array | string) =>
        createHash("sha256").update(data).digest("hex");
      const validDir = join(tempRoot, "morphdoc-mono", "1.0.0");
      const webBytes = Buffer.from([1, 2, 3, 4, 5]);
      const docxBytes = Buffer.from([10, 20, 30, 40, 50, 60]);
      const licenseText = "SIL OFL 1.1 Test";
      await mkdir(join(validDir, "fonts"), { recursive: true });
      await writeFile(join(validDir, "fonts", "mono.woff2"), webBytes);
      await writeFile(join(validDir, "fonts", "mono.ttf"), docxBytes);
      await writeFile(join(validDir, "OFL.txt"), licenseText, "utf8");
      await writeFile(
        join(validDir, "font-pack.json"),
        JSON.stringify({
          manifestVersion: 1,
          id: "morphdoc-mono",
          version: "1.0.0",
          name: "测试等宽字体包",
          description: "单元测试内置等宽字体包",
          license: "OFL-1.1",
          licenseFile: "OFL.txt",
          licenseSha256: sha(licenseText),
          licenseBytes: Buffer.byteLength(licenseText),
          compatibility: {
            minimumAppVersion: "0.1.0"
          },
          faces: [
            {
              id: "mono-regular",
              targets: ["MorphDoc Mono", "Consolas"],
              weight: 400,
              style: "normal",
              web: {
                path: "fonts/mono.woff2",
                format: "woff2",
                bytes: webBytes.byteLength,
                sha256: sha(webBytes)
              },
              docx: {
                path: "fonts/mono.ttf",
                format: "truetype",
                bytes: docxBytes.byteLength,
                sha256: sha(docxBytes)
              }
            }
          ]
        }),
        "utf8"
      );

      // 写入一个哈希篡改的无效字体包，验证会被严格跳过并产生告警
      const brokenDir = join(tempRoot, "tampered-pack", "1.0.0");
      await mkdir(join(brokenDir, "fonts"), { recursive: true });
      await writeFile(join(brokenDir, "fonts", "bad.woff2"), Buffer.from([9, 9]));
      await writeFile(join(brokenDir, "fonts", "bad.ttf"), Buffer.from([8, 8]));
      await writeFile(
        join(brokenDir, "font-pack.json"),
        JSON.stringify({
          manifestVersion: 1,
          id: "tampered-pack",
          version: "1.0.0",
          license: "OFL-1.1",
          faces: [
            {
              id: "bad",
              targets: ["FandolSong"],
              weight: 400,
              style: "normal",
              web: {
                path: "fonts/bad.woff2",
                format: "woff2",
                bytes: 2,
                sha256: "0".repeat(64)
              },
              docx: {
                path: "fonts/bad.ttf",
                format: "truetype",
                bytes: 2,
                sha256: "0".repeat(64)
              }
            }
          ]
        }),
        "utf8"
      );

      const warnings: string[] = [];
      const config = loadConfig({
        HOST: "127.0.0.1",
        PORT: "0",
        FONT_PACK_ROOT: tempRoot
      });
      expect(config.fontPackRoot).toBe(tempRoot);

      const registry = new ThemeRegistry({
        fontPackRoot: config.fontPackRoot,
        onWarning: (msg) => warnings.push(msg)
      });
      const bundle = await registry.resolveThemeBundle("gov-red-standard");
      expect(bundle.css).toContain("morphdoc-font-packs: morphdoc-mono@1.0.0");
      expect(bundle.css).toContain(
        "/renderer/assets/font-packs/morphdoc-mono/1.0.0/mono-regular/web"
      );
      expect(warnings.some((w) => w.includes("tampered-pack@1.0.0"))).toBe(true);

      const docxFonts = await registry.getDocxFonts("gov-red-standard");
      const matchedFont = docxFonts.find((f) =>
        f.source.startsWith("font-pack:morphdoc-mono/1.0.0/mono-regular/docx")
      );
      expect(matchedFont).toBeDefined();
      expect(Buffer.from(matchedFont!.content)).toEqual(docxBytes);
      expect(matchedFont!.aliases).toContain("MorphDoc Mono");

      const srv = createMorphdocServer({
        config,
        logger: false,
        themes: registry
      });
      await srv.app.listen({ host: "127.0.0.1", port: 0 });
      try {
        const addr = srv.app.server.address();
        const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
        const assetRes = await fetch(
          `${url}/renderer/assets/font-packs/morphdoc-mono/1.0.0/mono-regular/web`
        );
        expect(assetRes.status).toBe(200);
        expect(assetRes.headers.get("content-type")).toBe("font/woff2");
        expect(Buffer.from(await assetRes.arrayBuffer())).toEqual(webBytes);

        const missingRes = await fetch(
          `${url}/renderer/assets/font-packs/tampered-pack/1.0.0/bad/web`
        );
        expect(missingRes.status).toBe(404);

        // 验证新增公开 API：/api/v1/themes/:id/css（含 ?assetPrefix=/api）、assets、font-packs 与 /api/v1/render/document
        const publicCssDefault = await fetch(`${url}/api/v1/themes/gov-red-standard/css`);
        expect(publicCssDefault.status).toBe(200);
        expect(publicCssDefault.headers.get("content-type")).toContain("text/css");
        const defaultCssBody = await publicCssDefault.text();
        expect(defaultCssBody).toContain("/api/v1/themes/_shared/assets/");
        expect(defaultCssBody).toContain(
          "/api/v1/font-packs/morphdoc-mono/1.0.0/mono-regular/web"
        );

        const publicCssBff = await fetch(
          `${url}/api/v1/themes/gov-red-standard/css?assetPrefix=/api`
        );
        expect(publicCssBff.status).toBe(200);
        const bffCssBody = await publicCssBff.text();
        expect(bffCssBody).toContain("/api/themes/_shared/assets/");
        expect(bffCssBody).toContain(
          "/api/font-packs/morphdoc-mono/1.0.0/mono-regular/web"
        );

        const missingCss = await fetch(`${url}/api/v1/themes/no-such-theme/css`);
        expect(missingCss.status).toBe(404);

        const sharedPublicAsset = await fetch(
          `${url}/api/v1/themes/_shared/assets/official-fonts/FandolSong-Regular.woff2`
        );
        expect(sharedPublicAsset.status).toBe(200);
        expect(sharedPublicAsset.headers.get("x-content-type-options")).toBe("nosniff");

        const publicFontPack = await fetch(
          `${url}/api/v1/font-packs/morphdoc-mono/1.0.0/mono-regular/web`
        );
        expect(publicFontPack.status).toBe(200);
        expect(publicFontPack.headers.get("etag")).toBe(`"${sha(webBytes)}"`);
        expect(Buffer.from(await publicFontPack.arrayBuffer())).toEqual(webBytes);

        const docRender = await fetch(`${url}/api/v1/render/document`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            markdown: "# 标题\n\n正文 ![图](./a.png)",
            language: "zh-CN",
            resources: [{ path: "a.png", data: TINY_PNG_BASE64 }]
          })
        });
        expect(docRender.status).toBe(200);
        const renderedDoc = (await docRender.json()) as {
          articleHtml: string;
          metadata: { title: string };
          warnings: string[];
        };
        expect(renderedDoc.articleHtml).toContain(">标题</h1>");
        expect(renderedDoc.articleHtml).toContain("data:image/png;base64,");
        expect(renderedDoc.metadata.title).toBe("标题");

        const oversized = await fetch(`${url}/api/v1/render/document`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ markdown: "x".repeat(config.maxMarkdownBytes + 1) })
        });
        expect(oversized.status).toBe(413);

        const emptyRender = await fetch(`${url}/api/v1/render/document`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ markdown: "" })
        });
        expect(emptyRender.status).toBe(200);
      } finally {
        await srv.app.close();
      }
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
