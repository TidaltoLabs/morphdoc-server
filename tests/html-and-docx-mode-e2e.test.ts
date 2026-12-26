import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { unzipSync, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  renderMarkdown,
  type HtmlDiagnosticSummary
} from "@tidaltolabs/markdown-document";
import {
  DOCX_MIME_TYPE,
  DOCX_PANDOC_VERSION,
  type DocxHtmlMode
} from "@tidaltolabs/markdown-docx/config";
import {
  PandocDocxConverter,
  inspectDocxAcceptance,
  type PandocDocxConversionInput
} from "@tidaltolabs/markdown-docx/engine";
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

/** 自动探测本机可用的官方 Pandoc 3.9.0.2（CI 无 Pandoc 时优雅跳过真实导出子套件） */
function detectLocalPandoc(): string | undefined {
  const candidates = [
    process.env.PANDOC_PATH,
    "/Volumes/Projects/MorphDoc/apps/desktop/.runtime/pandoc/3.9.0.2/darwin-arm64/pandoc"
  ].filter((item): item is string => Boolean(item));
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  try {
    const resolved = execFileSync("which", ["pandoc"], { encoding: "utf-8" }).trim();
    if (resolved) {
      const ver = execFileSync(resolved, ["--version"], { encoding: "utf-8" });
      if (ver.includes(DOCX_PANDOC_VERSION)) {
        return resolved;
      }
    }
  } catch {
    // 宿主未安装 pandoc
  }
  return undefined;
}

const LOCAL_PANDOC = detectLocalPandoc();

const MIXED_HTML_DOCX_MARKDOWN = [
  "# 安全 HTML 与 DOCX 分级路由门禁",
  "",
  '<div align="center">',
  '<img src="assets/hero-light.png#gh-light-mode-only" alt="亮色徽标" width="120">',
  '<img src="assets/hero-dark.png#gh-dark-mode-only" alt="暗色徽标" width="120">',
  "",
  "## **墨呈** 混排标题",
  "</div>",
  "",
  "```html",
  '<script>alert("source-only")</script>',
  "```",
  "",
  "```html preview",
  "<style>",
  ".kpi-card { background: linear-gradient(135deg, #1f5463, #2c7a7b); color: #ffffff; padding: 14px; border-radius: 8px; }",
  "</style>",
  '<div class="kpi-card"><strong>显式渲染卡片</strong>：300 DPI 快照路由</div>',
  "```",
  "",
  '<div style="display:flex;gap:12px;border:1px solid #cbd5e1;padding:10px;border-radius:6px">',
  "  <div><strong>左栏</strong></div>",
  "  <div>右栏弹性布局</div>",
  "</div>",
  "",
  "<table>",
  "  <thead><tr><th>模块</th><th>说明</th></tr></thead>",
  "  <tbody>",
  "    <tr><td>普通表格</td><td>无图片，应保持原生可编辑 Word 表格</td></tr>",
  "  </tbody>",
  "</table>",
  "",
  "<table>",
  "  <tbody>",
  '    <tr><td><img src="assets/hero-light.png" alt="表格内缩进图片" width="48"></td><td>含图表格升级为快照</td></tr>',
  "  </tbody>",
  "</table>",
  "",
  "<details><summary>技术附录</summary>",
  "",
  "默认折叠、PDF/DOCX 自动展开的 **中文段落**。",
  "",
  "</details>",
  "",
  "```md-docx-html-snapshot",
  "用户伪造的保留快照围栏，绝不可触发快照注入。",
  "```",
  "",
  '<img src="http://127.0.0.1/ssrf.png" onerror="alert(1)">',
  '<a href="javascript:alert(2)">危险协议链接</a>',
  '<iframe srcdoc="<script>alert(3)</script>"></iframe>'
].join("\n");

describe("v0.9.0 安全 HTML、SSRF 防护与 DOCX htmlMode 全链路测试", () => {
  let srv: CreatedServer;
  let baseUrl = "";
  const capturedConversions: PandocDocxConversionInput[] = [];

  beforeAll(async () => {
    const config = loadConfig({
      HOST: "127.0.0.1",
      PORT: "0",
      PDF_CONCURRENCY: "1",
      PDF_MAX_QUEUE: "4",
      PDF_TIMEOUT_MS: "60000"
    });
    const fakeZip = zipSync({
      "[Content_Types].xml": new TextEncoder().encode("<Types/>"),
      "word/document.xml": new TextEncoder().encode("<w:document/>")
    });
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
          capturedConversions.push(input);
          return {
            docx: fakeZip,
            templateFingerprint: "html-mode-fp",
            templateCacheKey: "html-mode-key",
            validation: {
              templateFingerprint: "html-mode-fp",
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
            timings: { referenceMs: 1, pandocMs: 2, validationMs: 1 }
          };
        }
      }
    });

    srv = createMorphdocServer({
      config,
      logger: false,
      themes,
      pool,
      docxService: docxSvc
    });
    await srv.app.listen({ host: "127.0.0.1", port: 0 });
    baseUrl = srv.getLoopbackOrigin();
  });

  afterAll(async () => {
    await srv.app.close();
  });

  it("capabilities 暴露 html 能力清单，且非法 htmlMode/rawHtml/detailsMode 返回 400", async () => {
    const capResp = await fetch(`${baseUrl}/api/v1/capabilities`);
    expect(capResp.status).toBe(200);
    const caps = (await capResp.json()) as {
      html?: {
        rawModes: string[];
        detailsModes: string[];
        docxHtmlModes: string[];
      };
    };
    expect(caps.html).toEqual({
      rawModes: ["safe", "off"],
      detailsModes: ["native", "expand-all"],
      docxHtmlModes: ["auto", "snapshot", "raw-text"]
    });

    for (const [endpoint, payload] of [
      ["/api/v1/render/document", { markdown: "# A", rawHtml: "unsafe" }],
      ["/api/v1/render/document", { markdown: "# A", detailsMode: "collapse" }],
      ["/api/v1/render/docx", { markdown: "# A", htmlMode: "invalid" }],
      ["/api/v1/render/pdf", { markdown: "# A", rawHtml: "raw" }],
      ["/api/v1/render/preview-html", { markdown: "# A", detailsMode: "bad" }]
    ] as const) {
      const resp = await fetch(`${baseUrl}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      expect(resp.status).toBe(400);
      const body = (await resp.json()) as { error?: string };
      expect(body.error).toBe("VALIDATION_ERROR");
    }
  });

  it("POST /api/v1/render/document 覆盖安全 HTML、rawHtml=off、detailsMode、缩进表格图片解析与 XSS/SSRF 防护", async () => {
    const safeResp = await fetch(`${baseUrl}/api/v1/render/document`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: MIXED_HTML_DOCX_MARKDOWN,
        resources: [{ path: "assets/hero-light.png", data: TINY_PNG_BASE64 }]
      })
    });
    expect(safeResp.status).toBe(200);
    const safeDoc = (await safeResp.json()) as {
      articleHtml: string;
      bodyHtml: string;
    };
    expect(safeDoc.articleHtml).toContain('data-md-html-root="true"');
    expect(safeDoc.bodyHtml).toContain("data:image/png;base64,");
    expect(safeDoc.bodyHtml).not.toContain("hero-dark.png");
    expect(safeDoc.bodyHtml).toContain("lang=\"html\"");
    expect(safeDoc.bodyHtml).not.toContain("<script");
    expect(safeDoc.bodyHtml).not.toContain("onerror");
    expect(safeDoc.bodyHtml).not.toContain("javascript:");
    expect(safeDoc.bodyHtml).not.toContain("<iframe");
    expect(safeDoc.bodyHtml).toContain("<details>");
    expect(safeDoc.bodyHtml).not.toContain('<details open="">');

    const expandResp = await fetch(`${baseUrl}/api/v1/render/document`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: "<details><summary>附录</summary><p>内容</p></details>",
        detailsMode: "expand-all"
      })
    });
    expect(expandResp.status).toBe(200);
    const expandDoc = (await expandResp.json()) as { bodyHtml: string };
    expect(expandDoc.bodyHtml).toMatch(/<details[^>]*\sopen(?:="")?>/u);

    const offResp = await fetch(`${baseUrl}/api/v1/render/document`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: '<div class="box"><strong>原文</strong></div>' ,
        rawHtml: "off"
      })
    });
    expect(offResp.status).toBe(200);
    const offDoc = (await offResp.json()) as { bodyHtml: string };
    expect(offDoc.bodyHtml).toContain("&lt;div");
    expect(offDoc.bodyHtml).not.toContain('<div class="box">');

    // 验证 4 空格缩进 HTML <picture> 与 <details> 内嵌图片也被安全提取并绑定
    const indentedImgResp = await fetch(`${baseUrl}/api/v1/render/document`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: [
          "<table>",
          "  <tbody><tr><td>",
          '    <picture><img src="assets/in-table.png" alt="缩进图"></picture>',
          "  </td></tr></tbody>",
          "</table>",
          "",
          "<details>",
          "  <summary>折叠图片</summary>",
          '    <img src="assets/in-details.png" alt="折叠内图片">',
          "</details>"
        ].join("\n"),
        resources: [
          { path: "assets/in-table.png", data: TINY_PNG_BASE64 },
          { path: "assets/in-details.png", data: TINY_PNG_BASE64 }
        ]
      })
    });
    expect(indentedImgResp.status).toBe(200);
    const indentedDoc = (await indentedImgResp.json()) as { bodyHtml: string };
    expect((indentedDoc.bodyHtml.match(/data:image\/png;base64,/gu) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it("POST /api/v1/render/pdf 与 /preview-html 支持多页 HTML Scoped CSS、details 模式与 KaTeX/Mermaid 共存", async () => {
    const filler = Array.from(
      { length: 12 },
      (_, i) => `## 第 ${i + 1} 节\n\n用于触发分页，验证第 2 页 HTML 样式稳定性。`
    ).join("\n\n");
    const markdown = [
      "# 多页 HTML PDF 门禁",
      "",
      "公式 $E=mc^2$。",
      "",
      "```mermaid",
      "flowchart LR",
      '  A["输入"] --> B["渲染"]',
      "```",
      "",
      filler,
      "",
      "```html preview",
      "<style>.pg2-box { color: #1f5463; border: 1px solid #cbd5e1; padding: 10px; }</style>",
      '<div class="pg2-box">第二页 Scoped 卡片</div>',
      "```",
      "",
      "<details><summary>PDF 展开附录</summary><p>自动展开中文内容</p></details>"
    ].join("\n");

    const pdfResp = await fetch(`${baseUrl}/api/v1/render/pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown, theme: "typora-github" })
    });
    expect(pdfResp.status).toBe(200);
    expect(pdfResp.headers.get("x-echarts-error-count")).toBe("0");
    expect(pdfResp.headers.get("x-mermaid-error-count")).toBe("0");
    expect(Number(pdfResp.headers.get("x-page-count"))).toBeGreaterThanOrEqual(2);
    expect(Buffer.from(await pdfResp.arrayBuffer()).subarray(0, 5).toString("ascii")).toBe("%PDF-");

    const previewResp = await fetch(`${baseUrl}/api/v1/render/preview-html`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: "<details><summary>预览折叠项</summary><p>保持默认折叠</p></details>",
        theme: "typora-github"
      })
    });
    expect(previewResp.status).toBe(200);
    const preview = (await previewResp.json()) as { html: string };
    expect(preview.html).toContain('data-md-html-root="true"');
    expect(preview.html).not.toMatch(/<details[^>]*\sopen(?:="")?>/u);
  });

  it("Web 与服务端 CJK 强调修复同源一致，负例零误改，且导出 PDF 成功", async () => {
    const cjkCases = [
      "**建议关注优先级：**① 重点人群",
      "**提示：**1. 建议复查",
      "**结论（2025年）：**超重率下降",
      "*备注：*①",
      "**指标（口径）：**数值",
      "结论**（测试）**①",
      "```md\n**标题：**①\n```",
      "`**标题：**①`",
      "```html preview\n<p>**标题：**①</p>\n```",
      '<span title="**a：**1">属性负例</span>',
      "数学 $x = **a：**1 + y$。",
      "链接 https://example.com/**a：**1"
    ].join("\n\n");

    const webRendered = renderMarkdown(cjkCases);
    const docResp = await fetch(`${baseUrl}/api/v1/render/document`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown: cjkCases })
    });
    expect(docResp.status).toBe(200);
    const doc = (await docResp.json()) as { bodyHtml: string };
    expect(doc.bodyHtml).toBe(webRendered.bodyHtml);
    expect(doc.bodyHtml).toContain("<strong>建议关注优先级：</strong>① 重点人群");
    expect(doc.bodyHtml).toContain("<strong>提示：</strong>1. 建议复查");
    expect(doc.bodyHtml).toContain("<strong>结论（2025年）：</strong>超重率下降");
    expect(doc.bodyHtml).toContain("<em>备注：</em>①");
    expect(doc.bodyHtml).toContain("<strong>指标（口径）：</strong>数值");
    expect(doc.bodyHtml).toContain("结论<strong>（测试）</strong>①");
    expect(doc.bodyHtml).toContain("<code>**标题：**①</code>");
    expect(doc.bodyHtml).toContain("<p>**标题：**①</p>");
    expect(doc.bodyHtml).toContain('title="**a：**1"');
    expect(doc.bodyHtml).not.toContain("<strong>标题：</strong>");
    expect(doc.bodyHtml).not.toContain("\u200b");

    const previewResp = await fetch(`${baseUrl}/api/v1/render/preview-html`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown: cjkCases, theme: "typora-github" })
    });
    expect(previewResp.status).toBe(200);
    const preview = (await previewResp.json()) as { html: string };
    expect(preview.html).toMatch(/<strong\b[^>]*>建议关注优先级：<\/strong>① 重点人群/u);
    expect(preview.html).toMatch(/<strong\b[^>]*>结论（2025年）：<\/strong>超重率下降/u);
    expect(preview.html).toMatch(/<em\b[^>]*>备注：<\/em>①/u);
    expect(preview.html).toContain('title="**a：**1"');
    expect(preview.html).not.toMatch(/<strong\b[^>]*>标题：<\/strong>/u);

    const pdfResp = await fetch(`${baseUrl}/api/v1/render/pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown: cjkCases, theme: "typora-github" })
    });
    expect(pdfResp.status).toBe(200);
    expect(Buffer.from(await pdfResp.arrayBuffer()).subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("嵌套 details 在 expand-all 下展开保真且内部子卡片不跨页腰斩（真实 Chromium 分页 E2E）", async () => {
    const filler = Array.from(
      { length: 7 },
      (_, idx) => `## 前置章节 ${idx + 1}\n\n${"用于推进至页面底部边界，触发真实跨页分页与卡片保护验证。".repeat(3)}`
    ).join("\n\n");
    const cards = Array.from({ length: 5 }, (_, idx) => [
      "```html preview",
      "<style>",
      `.grid-${idx + 1} { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; }`,
      `.sub-card-${idx + 1} { padding: 16px; min-height: 180px; border-radius: 10px; background-image: linear-gradient(135deg, #1f5463, #2c7a7b); color: #ffffff; break-inside: avoid; page-break-inside: avoid; }`,
      "</style>",
      `<div class="grid-${idx + 1}" id="card-${idx + 1}">`,
      `  <div class="sub-card-${idx + 1}"><strong>卡片 ${idx + 1} 左：</strong>① 指标达标</div>`,
      `  <div class="sub-card-${idx + 1}"><strong>卡片 ${idx + 1} 右：</strong>1. 建议持续跟踪</div>`,
      "</div>",
      "```"
    ].join("\n")).join("\n\n");

    const markdown = [
      "# 嵌套折叠与子卡片防腰斩 E2E",
      "",
      filler,
      "",
      "<details>",
      "  <summary>外层技术附录（展开态）</summary>",
      "  <details>",
      "    <summary>内层子卡片组（嵌套展开）</summary>",
      "",
      cards,
      "",
      "  </details>",
      "</details>"
    ].join("\n");

    const previewResp = await fetch(`${baseUrl}/api/v1/render/preview-html`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown,
        theme: "typora-github",
        detailsMode: "expand-all"
      })
    });
    expect(previewResp.status).toBe(200);
    const preview = (await previewResp.json()) as { html: string; pageCount: number };
    expect(preview.pageCount).toBeGreaterThanOrEqual(2);
    // 所有内外层 details 均带 open 属性（不丢失）
    const detailsTags = preview.html.match(/<details\b[^>]*>/giu) ?? [];
    expect(detailsTags.length).toBeGreaterThanOrEqual(2);
    for (const tag of detailsTags) {
      expect(tag).toMatch(/\sopen(?:="")?(?:[\s>])/iu);
    }

    // 按页切分，校验每张子卡片仅出现在唯一一页中（严禁跨页腰斩重复拆分）
    const pageSegments = preview.html.split('<div class="pagedjs_page ').slice(1);
    expect(pageSegments.length).toBeGreaterThanOrEqual(2);
    for (let cardNum = 1; cardNum <= 5; cardNum += 1) {
      const marker = `id="card-${cardNum}"`;
      const hitPages = pageSegments.filter((seg) => seg.includes(marker));
      expect(hitPages.length).toBe(1);
      expect(preview.html).not.toMatch(
        new RegExp(`data-split-from="[^"]*"[^>]*id="card-${cardNum}"`, "iu")
      );
      expect(preview.html).not.toMatch(
        new RegExp(`id="card-${cardNum}"[^>]*data-split-to=`, "iu")
      );
    }

    // PDF 导出同步通过（默认 expand-all）
    const pdfResp = await fetch(`${baseUrl}/api/v1/render/pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown, theme: "typora-github" })
    });
    expect(pdfResp.status).toBe(200);
    expect(pdfResp.headers.get("x-echarts-error-count")).toBe("0");
    expect(pdfResp.headers.get("x-mermaid-error-count")).toBe("0");
    expect(Number(pdfResp.headers.get("x-page-count"))).toBeGreaterThanOrEqual(2);
    expect(Buffer.from(await pdfResp.arrayBuffer()).subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("安全脱敏诊断全链路回归：document / preview-html / pdf 返回结构化计数且零回显金丝雀原文", async () => {
    const canaries = [
      "CANARY_SCRIPT_SRV_1001",
      "oncanary_srv_attr_1002",
      "CANARY_JS_SRV_1003",
      "https://canary-css-url-1004.invalid/x.css",
      "--canary-css-var-1005"
    ];
    const attackMd = [
      "# 安全诊断回归",
      "",
      `<script>window.leak="${canaries[0]}";</script>`,
      `<p ${canaries[1]}="alert(1)">保留文本</p>`,
      `<a href="javascript:${canaries[2]}">坏链</a>`,
      "",
      "```html preview",
      "<style>",
      `@import url('${canaries[3]}');`,
      `.bad { position: fixed; z-index: 99999; ${canaries[4]}: red; width: expression(alert(1)); }`,
      "</style>",
      '<div class="bad">卡片正文</div>',
      "```"
    ].join("\n");

    const docResp = await fetch(`${baseUrl}/api/v1/render/document`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown: attackMd })
    });
    expect(docResp.status).toBe(200);
    const doc = (await docResp.json()) as {
      bodyHtml: string;
      htmlDiagnostics: unknown[];
      htmlDiagnosticsSummary: HtmlDiagnosticSummary;
    };

    const previewResp = await fetch(`${baseUrl}/api/v1/render/preview-html`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown: attackMd, theme: "typora-github" })
    });
    expect(previewResp.status).toBe(200);
    const preview = (await previewResp.json()) as {
      html: string;
      htmlDiagnostics: unknown[];
      htmlDiagnosticsSummary: HtmlDiagnosticSummary;
    };

    const pdfResp = await fetch(`${baseUrl}/api/v1/render/pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown: attackMd, theme: "typora-github" })
    });
    expect(pdfResp.status).toBe(200);

    for (const summary of [doc.htmlDiagnosticsSummary, preview.htmlDiagnosticsSummary]) {
      const cat = summary.categories;
      expect(cat.blockedTags).toBeGreaterThanOrEqual(1);
      expect(cat.blockedEventAttrs).toBeGreaterThanOrEqual(1);
      expect(cat.blockedUrls).toBeGreaterThanOrEqual(1);
      expect(cat.blockedCss).toBeGreaterThanOrEqual(4);
      expect(summary.blockedTotal).toBe(
        cat.blockedTags +
          cat.blockedEventAttrs +
          cat.blockedUrls +
          cat.blockedCss +
          cat.otherBlocked
      );
    }
    expect(Number(pdfResp.headers.get("x-html-blocked-count"))).toBe(
      doc.htmlDiagnosticsSummary.blockedTotal
    );
    expect(Number(pdfResp.headers.get("x-html-diagnostics-count"))).toBe(
      doc.htmlDiagnosticsSummary.total
    );

    const serializedDocDiag = JSON.stringify(doc.htmlDiagnostics);
    const serializedPreviewDiag = JSON.stringify(preview.htmlDiagnostics);
    for (const secret of canaries) {
      expect(doc.bodyHtml).not.toContain(secret);
      expect(preview.html).not.toContain(secret);
      expect(serializedDocDiag).not.toContain(secret);
      expect(serializedPreviewDiag).not.toContain(secret);
    }
  });

  it("二次渲染隔离端到端回归：document / preview-html / pdf / docx 在 breaks: true 下转义不误解析且合法混合容器正常", async () => {
    const mixedMd = [
      String.raw`\*\*提示：\*\*1. 转义`,
      "",
      String.raw`\*斜体转义\*`,
      "",
      String.raw`\[非链接\](https://example.com)`,
      "",
      "<div>**块内加粗**</div>",
      "",
      String.raw`<div>\*\*块内转义\*\*</div>`,
      "",
      "<table><tr><td>**单元格加粗**</td></tr></table>",
      "",
      "<details><summary>**标题**</summary>内容</details>",
      "",
      "<details><summary>口径说明</summary>\n\n分母为**应检人数**\n\n</details>",
      "",
      "$$",
      "a**b：**1",
      "$$"
    ].join("\n");

    const localWeb = renderMarkdown(mixedMd, { breaks: true });
    const docResp = await fetch(`${baseUrl}/api/v1/render/document`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown: mixedMd, breaks: true })
    });
    expect(docResp.status).toBe(200);
    const doc = (await docResp.json()) as { bodyHtml: string };
    expect(doc.bodyHtml).toBe(localWeb.bodyHtml);
    expect(doc.bodyHtml).toContain("<p>**提示：**1. 转义</p>");
    expect(doc.bodyHtml).toContain("<p>*斜体转义*</p>");
    expect(doc.bodyHtml).toContain("[非链接](");
    expect(doc.bodyHtml).toContain("<div><strong>块内加粗</strong></div>");
    expect(doc.bodyHtml).toContain("<div>**块内转义**</div>");
    expect(doc.bodyHtml).toContain("<td><strong>单元格加粗</strong></td>");
    expect(doc.bodyHtml).toContain("<summary><strong>标题</strong></summary>");
    expect(doc.bodyHtml).toContain("<summary>口径说明</summary>");
    expect(doc.bodyHtml).toContain("<p>分母为<strong>应检人数</strong></p>");
    expect(doc.bodyHtml).not.toContain("<strong>提示：</strong>");
    expect(doc.bodyHtml).not.toContain("<em>斜体转义</em>");
    expect(doc.bodyHtml).not.toContain("<strong>块内转义</strong>");
    expect(doc.bodyHtml).not.toContain("<strong>b：</strong>");
    expect(doc.bodyHtml).not.toContain(">非链接</a>");
    expect(doc.bodyHtml).not.toContain("<br><br>");

    const previewResp = await fetch(`${baseUrl}/api/v1/render/preview-html`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown: mixedMd, theme: "typora-github", breaks: true })
    });
    expect(previewResp.status).toBe(200);
    const preview = (await previewResp.json()) as { html: string };
    expect(preview.html).toContain("**提示：**1. 转义");
    expect(preview.html).toContain("*斜体转义*");
    expect(preview.html).toContain("[非链接](");
    expect(preview.html).toContain("**块内转义**");
    expect(preview.html).toMatch(/<strong\b[^>]*>块内加粗<\/strong>/u);
    expect(preview.html).toMatch(/<strong\b[^>]*>单元格加粗<\/strong>/u);
    expect(preview.html).toMatch(/<strong\b[^>]*>标题<\/strong>/u);
    expect(preview.html).toMatch(/<strong\b[^>]*>应检人数<\/strong>/u);
    expect(preview.html).not.toMatch(/<strong\b[^>]*>提示：<\/strong>/u);
    expect(preview.html).not.toMatch(/<em\b[^>]*>斜体转义<\/em>/u);
    expect(preview.html).not.toMatch(/<strong\b[^>]*>块内转义<\/strong>/u);
    expect(preview.html).not.toMatch(/<strong\b[^>]*>b：<\/strong>/u);
    expect(preview.html).not.toContain(">非链接</a>");
    expect(preview.html).not.toContain("<br><br>");

    const pdfResp = await fetch(`${baseUrl}/api/v1/render/pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown: mixedMd, theme: "typora-github" })
    });
    expect(pdfResp.status).toBe(200);
    expect(Buffer.from(await pdfResp.arrayBuffer()).subarray(0, 5).toString("ascii")).toBe("%PDF-");

    const docxResp = await fetch(`${baseUrl}/api/v1/render/docx`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown: mixedMd, theme: "formal-report" })
    });
    expect(docxResp.status).toBe(200);
    expect(docxResp.headers.get("content-type")).toBe(DOCX_MIME_TYPE);
  });

  it("DOCX htmlMode 三模式矩阵、rawHtml=off 降级、伪造围栏防御与异步任务链路", async () => {
    capturedConversions.length = 0;

    // 1. auto（默认）
    const autoResp = await fetch(`${baseUrl}/api/v1/render/docx`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: MIXED_HTML_DOCX_MARKDOWN,
        theme: "formal-report",
        resources: [{ path: "assets/hero-light.png", data: TINY_PNG_BASE64 }]
      })
    });
    expect(autoResp.status).toBe(200);
    expect(autoResp.headers.get("content-type")).toBe(DOCX_MIME_TYPE);
    const autoInput = capturedConversions.at(-1)!;
    expect(autoInput.htmlMode).toBe("auto");
    expect(autoInput.markdown).not.toContain("data-md-docx-html-snapshot");
    const autoHtmlMedia = autoInput.media.resources.filter((r) => r.kind === "html");
    expect(autoHtmlMedia.length).toBeGreaterThanOrEqual(3);
    for (const item of autoHtmlMedia) {
      expect(Buffer.from(item.content).subarray(0, 4).toString("hex")).toBe("89504e47");
    }
    // 无图普通 <table> 应保留在原生表格布局计划中（快照内含图表格已被排除）
    expect(autoInput.media.documentLayout?.tables.length).toBe(1);

    // 2. snapshot：纯语义 HTML 表格也升级为快照
    const snapResp = await fetch(`${baseUrl}/api/v1/render/docx`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: MIXED_HTML_DOCX_MARKDOWN,
        theme: "formal-report",
        htmlMode: "snapshot" satisfies DocxHtmlMode,
        resources: [{ path: "assets/hero-light.png", data: TINY_PNG_BASE64 }]
      })
    });
    expect(snapResp.status).toBe(200);
    const snapInput = capturedConversions.at(-1)!;
    expect(snapInput.htmlMode).toBe("snapshot");
    const snapHtmlMedia = snapInput.media.resources.filter((r) => r.kind === "html");
    expect(snapHtmlMedia.length).toBeGreaterThan(autoHtmlMedia.length);

    // 3. raw-text：零 html 快照
    const rawResp = await fetch(`${baseUrl}/api/v1/render/docx`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: MIXED_HTML_DOCX_MARKDOWN,
        theme: "formal-report",
        htmlMode: "raw-text" satisfies DocxHtmlMode,
        resources: [{ path: "assets/hero-light.png", data: TINY_PNG_BASE64 }]
      })
    });
    expect(rawResp.status).toBe(200);
    const rawInput = capturedConversions.at(-1)!;
    expect(rawInput.htmlMode).toBe("raw-text");
    expect(rawInput.media.resources.filter((r) => r.kind === "html").length).toBe(0);

    // 4. rawHtml="off" 强制降级 htmlMode 为 raw-text
    const offDocxResp = await fetch(`${baseUrl}/api/v1/render/docx`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: MIXED_HTML_DOCX_MARKDOWN,
        theme: "formal-report",
        rawHtml: "off",
        htmlMode: "snapshot",
        resources: [{ path: "assets/hero-light.png", data: TINY_PNG_BASE64 }]
      })
    });
    expect(offDocxResp.status).toBe(200);
    const offDocxInput = capturedConversions.at(-1)!;
    expect(offDocxInput.htmlMode).toBe("raw-text");
    expect(offDocxInput.media.resources.filter((r) => r.kind === "html").length).toBe(0);

    // 5. 异步任务透传 htmlMode="snapshot"
    const jobResp = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: MIXED_HTML_DOCX_MARKDOWN,
        format: "docx",
        theme: "formal-report",
        htmlMode: "snapshot",
        resources: [{ path: "assets/hero-light.png", data: TINY_PNG_BASE64 }]
      })
    });
    expect(jobResp.status).toBe(202);
    const { jobId } = (await jobResp.json()) as { jobId: string };
    const sseText = await (await fetch(`${baseUrl}/api/v1/jobs/${jobId}/events`)).text();
    expect(sseText).toContain('"status":"completed"');
    const artifact = Buffer.from(
      await (await fetch(`${baseUrl}/api/v1/jobs/${jobId}/artifact`)).arrayBuffer()
    );
    expect(artifact.subarray(0, 2).toString("ascii")).toBe("PK");
    expect(capturedConversions.at(-1)?.htmlMode).toBe("snapshot");
  });

  describe.skipIf(!LOCAL_PANDOC)("真实 Pandoc 3.9.0.2 三模式 DOCX OOXML 端到端门禁", () => {
    let realSrv: CreatedServer;
    let realUrl = "";
    let tempDir = "";

    beforeAll(async () => {
      tempDir = await mkdtemp(join(tmpdir(), "morphdoc-srv-pandoc-"));
      const pandocBin = LOCAL_PANDOC!;
      const defaultRef = execFileSync(pandocBin, ["--print-default-data-file", "reference.docx"]);
      const runtime = {
        probe: async () => ({
          capability: {
            format: "docx" as const,
            status: "available" as const,
            expectedVersion: DOCX_PANDOC_VERSION,
            detectedVersion: DOCX_PANDOC_VERSION
          },
          executablePath: pandocBin
        }),
        getExecutablePath: async () => pandocBin,
        getDefaultReferenceDocx: async () => new Uint8Array(defaultRef)
      };
      const config = loadConfig({
        HOST: "127.0.0.1",
        PORT: "0",
        PDF_CONCURRENCY: "1",
        PDF_MAX_QUEUE: "2",
        PDF_TIMEOUT_MS: "60000"
      });
      const themes = new ThemeRegistry({ defaultThemeId: config.defaultThemeId });
      const pool = new BrowserPool(config);
      const docxSvc = new DocxService({
        config,
        themes,
        pool,
        pandocRuntime: runtime,
        pandocConverter: new PandocDocxConverter({ runtime, temporaryRoot: tempDir })
      });
      realSrv = createMorphdocServer({
        config,
        logger: false,
        themes,
        pool,
        docxService: docxSvc
      });
      await realSrv.app.listen({ host: "127.0.0.1", port: 0 });
      realUrl = realSrv.getLoopbackOrigin();
    });

    afterAll(async () => {
      await realSrv.app.close();
      if (tempDir) {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it("auto / snapshot / raw-text 三模式生成有效 OOXML 且无原始 HTML 或脚本泄漏", async () => {
      const a4Page = {
        widthTwips: Math.round((210 * 1440) / 25.4),
        heightTwips: Math.round((297 * 1440) / 25.4),
        orientation: "portrait" as const,
        marginsTwips: {
          top: Math.round((37 * 1440) / 25.4),
          right: Math.round((26 * 1440) / 25.4),
          bottom: Math.round((35 * 1440) / 25.4),
          left: Math.round((28 * 1440) / 25.4)
        }
      };
      for (const mode of ["auto", "snapshot", "raw-text"] as const) {
        const resp = await fetch(`${realUrl}/api/v1/render/docx`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            markdown: MIXED_HTML_DOCX_MARKDOWN,
            theme: "formal-report",
            htmlMode: mode,
            resources: [{ path: "assets/hero-light.png", data: TINY_PNG_BASE64 }]
          })
        });
        if (resp.status !== 200) {
          throw new Error(`mode=${mode} status=${resp.status} body=${await resp.text()}`);
        }
        expect(resp.status).toBe(200);
        const bytes = new Uint8Array(await resp.arrayBuffer());
        expect(bytes.subarray(0, 2)).toEqual(new Uint8Array([0x50, 0x4b]));
        const entries = unzipSync(bytes);
        const docXml = new TextDecoder().decode(entries["word/document.xml"]!);
        const pngNames = Object.keys(entries).filter((name) =>
          name.startsWith("word/media/") && name.endsWith(".png")
        );
        expect(docXml).not.toContain("data-md-docx-html-snapshot");
        expect(docXml).not.toContain("<iframe");
        expect(docXml).not.toContain("<script");
        if (mode !== "raw-text") {
          expect(docXml).not.toContain("onerror=");
          expect(docXml).not.toContain("javascript:");
        } else {
          // raw-text 模式下原始 HTML 仅作为已转义的 Word 纯文本保留，不得产生可点击危险超链接
          expect(docXml).not.toContain("<w:hyperlink");
        }
        if (mode === "auto") {
          expect(pngNames.length).toBeGreaterThanOrEqual(3);
          const report = inspectDocxAcceptance(bytes, {
            id: `server-${mode}`,
            page: a4Page,
            requiredText: ["安全 HTML 与 DOCX 分级路由门禁", "原生可编辑 Word 表格", "技术附录", "source-only"],
            minimumTables: 1,
            minimumDrawings: 3,
            minimumPngImages: 3,
            forbidInternalMarkers: true
          });
          expect(report.structure.altChunkCount).toBe(0);
        } else if (mode === "snapshot") {
          expect(pngNames.length).toBeGreaterThanOrEqual(4);
          const report = inspectDocxAcceptance(bytes, {
            id: `server-${mode}`,
            page: a4Page,
            requiredText: ["安全 HTML 与 DOCX 分级路由门禁", "source-only"],
            minimumDrawings: 4,
            minimumPngImages: 4,
            forbidInternalMarkers: true
          });
          expect(report.structure.altChunkCount).toBe(0);
        } else {
          expect(docXml).toContain("source-only");
        }
      }
    });

    it("仅含 B 类单张 HTML <img> 且无 A 类快照时，auto 模式仍与 Pandoc 严格 1:1 对齐", async () => {
      const resp = await fetch(`${realUrl}/api/v1/render/docx`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          markdown: [
            "# 仅 B 类图片回归",
            "",
            '<img src="assets/hero-light.png" alt="单张 HTML 图片" width="80">',
            "",
            '<img src="http://127.0.0.1/blocked-b-class.png" alt="被拦截图片">'
          ].join("\n"),
          theme: "formal-report",
          htmlMode: "auto",
          resources: [{ path: "assets/hero-light.png", data: TINY_PNG_BASE64 }]
        })
      });
      if (resp.status !== 200) {
        throw new Error(`status=${resp.status} body=${await resp.text()}`);
      }
      expect(resp.status).toBe(200);
      const bytes = new Uint8Array(await resp.arrayBuffer());
      expect(bytes.subarray(0, 2)).toEqual(new Uint8Array([0x50, 0x4b]));
      const report = inspectDocxAcceptance(bytes, {
        id: "server-b-class-only",
        page: {
          widthTwips: Math.round((210 * 1440) / 25.4),
          heightTwips: Math.round((297 * 1440) / 25.4),
          orientation: "portrait" as const,
          marginsTwips: {
            top: Math.round((37 * 1440) / 25.4),
            right: Math.round((26 * 1440) / 25.4),
            bottom: Math.round((35 * 1440) / 25.4),
            left: Math.round((28 * 1440) / 25.4)
          }
        },
        requiredText: ["仅 B 类图片回归"],
        minimumDrawings: 2,
        minimumPngImages: 2,
        forbidInternalMarkers: true
      });
      expect(report.structure.altChunkCount).toBe(0);
    });
  });
});
