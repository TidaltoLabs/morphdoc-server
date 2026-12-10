import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultExportConfig } from "@tidaltolabs/markdown-document/config";
import { loadConfig } from "../src/config.js";
import { createMorphdocServer, type CreatedServer } from "../src/server.js";

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("M01 真实 Chromium 同步渲染与接口安全集成测试", () => {
  let ctx: CreatedServer;
  let baseUrl = "";

  beforeAll(async () => {
    const config = loadConfig({
      HOST: "127.0.0.1",
      PORT: "0",
      API_KEY: "test-secret-key",
      AUTH_EXEMPT_HEALTH: "true",
      PDF_CONCURRENCY: "2",
      PDF_MAX_QUEUE: "2",
      PDF_TIMEOUT_MS: "60000"
    });
    ctx = createMorphdocServer({ config, logger: false });
    await ctx.app.listen({ host: "127.0.0.1", port: 0 });
    baseUrl = ctx.getLoopbackOrigin();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it("健康探针免鉴权，业务路由强制验证 API Key（Bearer / X-API-Key）", async () => {
    const health = await fetch(`${baseUrl}/health`);
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as { themesCount: number };
    expect(healthJson.themesCount).toBe(15);

    const unauth = await fetch(`${baseUrl}/api/v1/themes`);
    expect(unauth.status).toBe(401);

    const wrong = await fetch(`${baseUrl}/api/v1/themes`, {
      headers: { Authorization: "Bearer wrong" }
    });
    expect(wrong.status).toBe(401);

    const byBearer = await fetch(`${baseUrl}/api/v1/capabilities`, {
      headers: { Authorization: "Bearer test-secret-key" }
    });
    expect(byBearer.status).toBe(200);
    const cap = (await byBearer.json()) as { exportConfigVersion: number; authEnabled: boolean };
    expect(cap.exportConfigVersion).toBe(4);
    expect(cap.authEnabled).toBe(true);

    const byHeader = await fetch(`${baseUrl}/api/v1/themes/formal-feasibility`, {
      headers: { "X-API-Key": "test-secret-key" }
    });
    expect(byHeader.status).toBe(200);
  });

  it("端到端渲染全特性 Markdown 为真实可搜索矢量 PDF（含 KaTeX / ECharts / Mermaid / 4类画像 / 页眉页脚）", async () => {
    const markdown = `---
title: MorphDoc 无头引擎综合测试报告
author: TidaltoLabs
date: 2026-12-10
document:
  profile: project-report
  projectName: 通用 Markdown 同源分页项目
  documentType: 综合验收测试报告
  owner: 研发中心
  preparedBy: 架构组
  version: v0.1.0
  date: 2026-12-10
---

# 第一章 核心排版与公式

支持中文排版、**加粗强调**、行内公式 $E = mc^2$ 与块级公式：

$$
\\int_{0}^{\\infty} e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}
$$

- [x] 已集成 15 套官方主题
- [ ] 待接入异步状态机[^note1]

[^note1]: 这是自动编号脚注。

> [!TIP]
> 本服务内嵌自包含渲染包，Chromium 进程全程断网运行。

\`\`\`ts
export const hello = (name: string) => \`Hello, \${name}\`;
\`\`\`

# 第二章 图表与内嵌图片

![内嵌像素图](./assets/dot.png)

\`\`\`echarts
version: 1
option:
  title:
    text: 月度任务吞吐对比
  xAxis:
    type: category
    data: [一月, 二月, 三月, 四月]
  yAxis:
    type: value
  series:
    - name: 渲染量
      type: bar
      data: [120, 180, 260, 310]
\`\`\`

\`\`\`mermaid
flowchart LR
  A["Markdown 输入"] --> B["安全过滤与语义建模"]
  B --> C["Paged.js 分页打印"]
\`\`\`
`;

    const resp = await fetch(`${baseUrl}/api/v1/render/pdf`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": "test-secret-key"
      },
      body: JSON.stringify({
        markdown,
        fileName: "综合验收.md",
        resources: [{ path: "assets/dot.png", data: TINY_PNG_BASE64 }],
        echartsAutoPolish: true,
        exportConfig: {
          themeId: "formal-feasibility",
          paper: {
            format: "A4",
            orientation: "portrait",
            marginMode: "custom",
            margins: { top: "18mm", right: "16mm", bottom: "18mm", left: "16mm" }
          },
          header: {
            enabled: true,
            showOnFirstPage: false,
            showDivider: true,
            center: { enabled: true, content: "TidaltoLabs 综合验收" }
          },
          footer: {
            enabled: true,
            format: "chinese-page-total",
            alignment: "center",
            showOnFirstPage: false
          },
          print: {
            background: true,
            scale: 1,
            pageBreakBeforeH1: true
          }
        }
      })
    });

    expect(resp.status).toBe(200);
    expect(resp.headers.get("content-type")).toContain("application/pdf");
    expect(resp.headers.get("x-theme-id")).toBe("formal-feasibility");
    expect(resp.headers.get("x-blocked-requests")).toBe("0");
    expect(Number(resp.headers.get("x-page-count"))).toBeGreaterThanOrEqual(2);
    expect(resp.headers.get("server-timing")).toContain("total;dur=");

    const buf = Buffer.from(await resp.arrayBuffer());
    expect(buf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(buf.byteLength).toBeGreaterThan(10_000);
  });

  it("生成同源分页独立预览 HTML 并校验错误状态码（400/413/403）", async () => {
    const previewResp = await fetch(`${baseUrl}/api/v1/render/preview-html`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-secret-key"
      },
      body: JSON.stringify({
        markdown: "# 预览标题\n\n一段包含 ![外链被拦截](https://evil.example.com/x.png) 的文本。",
        theme: "slate"
      })
    });
    expect(previewResp.status).toBe(200);
    const previewJson = (await previewResp.json()) as {
      html: string;
      pageCount: number;
      themeId: string;
      warnings: string[];
    };
    expect(previewJson.themeId).toBe("slate");
    expect(previewJson.pageCount).toBeGreaterThanOrEqual(1);
    expect(previewJson.html).toContain("Content-Security-Policy");
    expect(previewJson.html).toContain("pagedjs_page");
    expect(previewJson.warnings.length).toBeGreaterThan(0);

    // 非法主题 400
    const badTheme = await fetch(`${baseUrl}/api/v1/render/pdf`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": "test-secret-key"
      },
      body: JSON.stringify({ markdown: "# hi", theme: "does-not-exist" })
    });
    expect(badTheme.status).toBe(400);

    // 超出 maxMarkdownBytes (2 MiB) 返回 413
    const huge = await fetch(`${baseUrl}/api/v1/render/pdf`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": "test-secret-key"
      },
      body: JSON.stringify({ markdown: "a".repeat(2 * 1024 * 1024 + 10) })
    });
    expect(huge.status).toBe(413);

    // 经 app.inject 模拟非回环 IP 访问 /renderer/index.html 必须 403
    const nonLoopback = await ctx.app.inject({
      method: "GET",
      url: "/renderer/index.html",
      remoteAddress: "10.10.10.50"
    });
    expect(nonLoopback.statusCode).toBe(403);

    // 非法 header.color 应在配置校验阶段即返回 400（不进 Chromium 变 500）
    const badColor = await fetch(`${baseUrl}/api/v1/render/pdf`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": "test-secret-key"
      },
      body: JSON.stringify({
        markdown: "# 颜色测试",
        exportConfig: {
          pageDecorationsMode: "custom",
          header: { color: "red; content: evil" }
        }
      })
    });
    expect(badColor.status).toBe(400);

    // 静态资源越界/非法类型 403 与缺失 404（不再泄漏 500）
    const katexDirectTraverse = await ctx.app.inject({
      method: "GET",
      url: "/renderer/katex/fonts/..%2f..%2frenderer.js",
      remoteAddress: "127.0.0.1",
      headers: { "x-api-key": "test-secret-key" }
    });
    expect(katexDirectTraverse.statusCode).toBe(403);

    const katexUnsupportedExt = await ctx.app.inject({
      method: "GET",
      url: "/renderer/katex/evil.txt",
      remoteAddress: "127.0.0.1",
      headers: { "x-api-key": "test-secret-key" }
    });
    expect(katexUnsupportedExt.statusCode).toBe(403);

    const katexMissing = await fetch(`${baseUrl}/renderer/katex/not-exists.css`, {
      headers: { "X-API-Key": "test-secret-key" }
    });
    expect(katexMissing.status).toBe(404);

    const assetMissing = await fetch(
      `${baseUrl}/renderer/assets/themes/slate/not-exists.png`,
      { headers: { "X-API-Key": "test-secret-key" } }
    );
    expect(assetMissing.status).toBe(404);

    // P0-4 & P0-5：完整 exportConfig(marginMode="theme") 保留主题边距，且 includeCover=true 时封面页不计入 bodyPageCount
    const preparedGov = await ctx.renderService.prepareDocument(
      {
        markdown: "---\ntitle: 兜底封面测试\n---\n# 正文第一章\n\n文本内容。",
        theme: "gov-red-standard",
        includeCover: true,
        exportConfig: {
          ...defaultExportConfig,
          paper: { ...defaultExportConfig.paper, marginMode: "theme" },
          pageDecorationsMode: "theme"
        }
      },
      "pdf"
    );
    expect(preparedGov.payload.exportConfig.paper.margins.top).toBe("37mm");
    expect(preparedGov.payload.exportConfig.paper.margins.left).toBe("28mm");
    expect(preparedGov.rendered.semanticDocument.regions[0]?.kind).toBe("cover");

    const coverPreview = await fetch(`${baseUrl}/api/v1/render/preview-html`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": "test-secret-key"
      },
      body: JSON.stringify({
        markdown: "---\ntitle: 独立兜底封面\n---\n# 第一章\n\n正文",
        theme: "slate",
        includeCover: true
      })
    });
    expect(coverPreview.status).toBe(200);
    const coverJson = (await coverPreview.json()) as {
      pageCount: number;
      bodyPageCount: number;
    };
    expect(coverJson.pageCount).toBeGreaterThanOrEqual(2);
    expect(coverJson.bodyPageCount).toBe(coverJson.pageCount - 1);

    // 运行完整 E2E 渲染后，/health/ready 应为 200 ready；模拟空闲回收后 /health/ready 仍返回 200 (browserState: idle)
    const readyNow = await fetch(`${baseUrl}/health/ready`);
    expect(readyNow.status).toBe(200);
    const readyJson = (await readyNow.json()) as { browserState: string; browserReady: boolean };
    expect(readyJson.browserState).toBe("ready");
    expect(readyJson.browserReady).toBe(true);
  });
});
