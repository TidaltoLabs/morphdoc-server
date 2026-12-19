import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createMorphdocServer, type CreatedServer } from "../src/server.js";

function parsePngSize(buf: Buffer): { width: number; height: number } {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  expect(sig.every((b, idx) => buf[idx] === b)).toBe(true);
  expect(buf.subarray(12, 16).toString("ascii")).toBe("IHDR");
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

const SAMPLE_MERMAID = `flowchart LR
  A["需求评审"] --> B{"技术方案确认"}
  B -->|通过| C["核心包开发"]
  B -->|调整| A
  C --> D["服务超分出图"]`;

const SAMPLE_ECHARTS_YAML = `version: 1
theme: aurora-glass
option:
  title:
    text: 季度核心指标趋势
  tooltip:
    trigger: axis
  legend:
    top: 32
  xAxis:
    type: category
    data: ["Q1", "Q2", "Q3", "Q4"]
  yAxis:
    type: value
  series:
    - name: 营收
      type: bar
      data: [120, 185, 240, 310]
    - name: 同比
      type: line
      data: [95, 140, 190, 260]`;

describe("M06 独立图表超分渲染与零浏览器校验集成测试", () => {
  let ctx: CreatedServer;
  let baseUrl = "";

  beforeAll(async () => {
    const config = loadConfig({
      HOST: "127.0.0.1",
      PORT: "0",
      API_KEY: "asset-test-key",
      PDF_CONCURRENCY: "2",
      PDF_MAX_QUEUE: "4",
      PDF_TIMEOUT_MS: "60000",
      ASSET_MAX_EDGE_PX: "4096",
      ASSET_MAX_TOTAL_PIXELS: "16777216"
    });
    ctx = createMorphdocServer({ config, logger: false });
    await ctx.app.listen({ host: "127.0.0.1", port: 0 });
    baseUrl = ctx.getLoopbackOrigin();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it("GET /api/v1/capabilities 返回完整 assets 元信息与默认规格", async () => {
    const resp = await fetch(`${baseUrl}/api/v1/capabilities`, {
      headers: { "X-API-Key": "asset-test-key" }
    });
    expect(resp.status).toBe(200);
    const data = (await resp.json()) as {
      assets: {
        formats: string[];
        presets: Array<{ id: string }>;
        defaults: { format: string; scale: number; padding: number };
        limits: { maxEdgePx: number; maxTotalPixels: number };
        mermaidThemes: Array<{ name: string }>;
        echartsThemes: Array<{ name: string }>;
      };
    };
    expect(data.assets.formats).toEqual(["png", "webp", "jpeg", "svg"]);
    expect(data.assets.presets.map((p) => p.id)).toContain("im-card");
    expect(data.assets.defaults).toMatchObject({ format: "png", scale: 2, padding: 16 });
    expect(data.assets.limits).toMatchObject({ maxEdgePx: 4096, maxTotalPixels: 16777216 });
    expect(data.assets.mermaidThemes.map((t) => t.name)).toContain("midnight-glass");
    expect(data.assets.echartsThemes.length).toBeGreaterThanOrEqual(40);
  });

  it("零浏览器校验 /api/v1/validate/mermaid 与 /api/v1/validate/echarts 拦截非法输入", async () => {
    const okMmd = await fetch(`${baseUrl}/api/v1/validate/mermaid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({ code: SAMPLE_MERMAID, theme: "midnight-glass" })
    });
    expect(okMmd.status).toBe(200);
    expect(await okMmd.json()).toMatchObject({
      valid: true,
      diagramType: "flowchart",
      theme: "midnight-glass",
      layout: "elk"
    });

    const badMmdTheme = await fetch(`${baseUrl}/api/v1/validate/mermaid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({ code: SAMPLE_MERMAID, theme: "non-existent-theme" })
    });
    expect(badMmdTheme.status).toBe(200);
    expect(await badMmdTheme.json()).toMatchObject({ valid: false });

    const xssMmd = await fetch(`${baseUrl}/api/v1/validate/mermaid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({ code: "flowchart TD\nA[<script>alert(1)</script>]-->B" })
    });
    expect(xssMmd.status).toBe(200);
    expect(await xssMmd.json()).toMatchObject({ valid: false });

    const okEc = await fetch(`${baseUrl}/api/v1/validate/echarts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({ yaml: SAMPLE_ECHARTS_YAML, outputWidth: 2400, padding: 16 })
    });
    expect(okEc.status).toBe(200);
    const okEcJson = (await okEc.json()) as {
      valid: boolean;
      seriesTypes: string[];
      recommendedGeometry: { outputWidth: number };
    };
    expect(okEcJson.valid).toBe(true);
    expect(okEcJson.seriesTypes).toEqual(["bar", "line"]);
    expect(okEcJson.recommendedGeometry.outputWidth).toBeGreaterThanOrEqual(1200);

    const badEc = await fetch(`${baseUrl}/api/v1/validate/echarts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({ yaml: "version: 1\noption:\n  renderItem: evil\n  series: []" })
    });
    expect(badEc.status).toBe(200);
    expect(await badEc.json()).toMatchObject({ valid: false });

    // 官方 YAML frontmatter 回归：flowchart ELK / sequenceDiagram neutral 通过，未闭合 --- 与 securityLevel 拦截
    const fmFlow = "---\nconfig:\n  layout: elk\n---\nflowchart LR\n  A[输入] --> B[输出]";
    const fmFlowVal = await fetch(`${baseUrl}/api/v1/validate/mermaid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({ code: fmFlow })
    });
    expect(fmFlowVal.status).toBe(200);
    expect(await fmFlowVal.json()).toMatchObject({
      valid: true,
      diagramType: "flowchart",
      layout: "elk"
    });

    const fmSeq = "---\nconfig:\n  theme: neutral\n---\nsequenceDiagram\n  U->>S: 请求\n  S-->>U: 返回";
    const fmSeqVal = await fetch(`${baseUrl}/api/v1/validate/mermaid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({ code: fmSeq })
    });
    expect(fmSeqVal.status).toBe(200);
    expect(await fmSeqVal.json()).toMatchObject({
      valid: true,
      diagramType: "sequenceDiagram",
      layout: "dagre"
    });

    for (const badCode of [
      "---\nconfig:\n  layout: elk\nflowchart LR\n  A --> B",
      "---\nconfig:\n  securityLevel: loose\n---\nflowchart LR\n  A --> B",
      '---\nconfig: { "securityLevel": "loose" }\n---\nflowchart LR\n  A --> B'
    ]) {
      const badResp = await fetch(`${baseUrl}/api/v1/validate/mermaid`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
        body: JSON.stringify({ code: badCode })
      });
      expect(badResp.status).toBe(200);
      expect(await badResp.json()).toMatchObject({ valid: false });
    }
  });

  it("真实 Chromium 渲染带官方 YAML frontmatter 的 Mermaid（flowchart ELK 与 sequenceDiagram neutral）", async () => {
    const fmFlowSvg = await fetch(`${baseUrl}/api/v1/render/mermaid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({
        code: "---\nconfig:\n  layout: elk\n---\nflowchart LR\n  A[输入] --> B[输出]",
        format: "svg"
      })
    });
    expect(fmFlowSvg.status).toBe(200);
    expect(fmFlowSvg.headers.get("x-layout-used")).toBe("elk");
    const flowSvgText = await fmFlowSvg.text();
    expect(flowSvgText).toContain("<svg");

    const fmSeqSvg = await fetch(`${baseUrl}/api/v1/render/mermaid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({
        code: "---\nconfig:\n  theme: neutral\n---\nsequenceDiagram\n  U->>S: 请求\n  S-->>U: 返回",
        format: "svg"
      })
    });
    expect(fmSeqSvg.status).toBe(200);
    const seqSvgText = await fmSeqSvg.text();
    expect(seqSvgText).toContain("<svg");
  });

  it("真实 Chromium 渲染 Mermaid 多格式（超分 PNG / 透明 PNG / WebP / JPEG / SVG / preset / contain）", async () => {
    // 1. 默认超分 PNG（2x）
    const pngResp = await fetch(`${baseUrl}/api/v1/render/mermaid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({
        code: SAMPLE_MERMAID,
        preset: "im-card",
        theme: "aurora-glass",
        fileName: "arch-diagram"
      })
    });
    expect(pngResp.status).toBe(200);
    expect(pngResp.headers.get("content-type")).toBe("image/png");
    expect(pngResp.headers.get("x-asset-format")).toBe("png");
    expect(pngResp.headers.get("x-theme-id")).toBe("aurora-glass");
    expect(pngResp.headers.get("x-layout-used")).toBe("elk");
    expect(pngResp.headers.get("x-blocked-requests")).toBe("0");
    const pngBuf = Buffer.from(await pngResp.arrayBuffer());
    const pngSize = parsePngSize(pngBuf);
    expect(pngSize.width).toBe(1920);
    expect(pngSize.height).toBeGreaterThan(200);
    expect(Number(pngResp.headers.get("x-image-width"))).toBe(1920);

    // 2. 透明底 PNG（contain 模式指定画布与倍率）
    const transResp = await fetch(`${baseUrl}/api/v1/render/mermaid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({
        code: SAMPLE_MERMAID,
        theme: "midnight-glass",
        fit: "contain",
        width: 800,
        height: 450,
        scale: 2,
        background: "transparent"
      })
    });
    expect(transResp.status).toBe(200);
    const transSize = parsePngSize(Buffer.from(await transResp.arrayBuffer()));
    expect(transSize).toEqual({ width: 1600, height: 900 });

    // 3. WebP + JPEG（transparent 自动降级底色）+ SVG
    for (const fmt of ["webp", "jpeg", "svg"] as const) {
      const resp = await fetch(`${baseUrl}/api/v1/render/mermaid`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
        body: JSON.stringify({
          code: SAMPLE_MERMAID,
          format: fmt,
          background: "transparent",
          width: 720
        })
      });
      expect(resp.status).toBe(200);
      const buf = Buffer.from(await resp.arrayBuffer());
      if (fmt === "webp") {
        expect(buf.subarray(0, 4).toString("ascii")).toBe("RIFF");
        expect(buf.subarray(8, 12).toString("ascii")).toBe("WEBP");
      } else if (fmt === "jpeg") {
        expect(buf[0]).toBe(0xff);
        expect(buf[1]).toBe(0xd8);
      } else {
        expect(buf.toString("utf-8")).toContain("<svg");
        expect(buf.toString("utf-8")).toContain("需求评审");
      }
    }
  }, 60_000);

  it("真实 Chromium 渲染 ECharts YAML（超分 PNG / 主题切换 / 透明底 / outputWidth / WebP / SVG）", async () => {
    // 1. 默认超分 PNG + midnight-glass 深色主题 + outputWidth
    const pngResp = await fetch(`${baseUrl}/api/v1/render/echarts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({
        yaml: SAMPLE_ECHARTS_YAML,
        theme: "midnight-glass",
        outputWidth: 2400,
        outputHeight: 1350,
        padding: 16
      })
    });
    expect(pngResp.status).toBe(200);
    expect(pngResp.headers.get("content-type")).toBe("image/png");
    expect(pngResp.headers.get("x-theme-id")).toBe("midnight-glass");
    const pngBuf = Buffer.from(await pngResp.arrayBuffer());
    const size = parsePngSize(pngBuf);
    expect(size.width).toBeGreaterThanOrEqual(2390);
    expect(size.width).toBeLessThanOrEqual(2410);
    expect(size.height).toBeGreaterThanOrEqual(1340);
    expect(size.height).toBeLessThanOrEqual(1360);

    // 2. 透明底 WebP 与矢量 SVG
    const webpResp = await fetch(`${baseUrl}/api/v1/render/echarts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({
        yaml: SAMPLE_ECHARTS_YAML,
        format: "webp",
        background: "transparent",
        width: 900,
        height: 500,
        scale: 2
      })
    });
    expect(webpResp.status).toBe(200);
    const webpBuf = Buffer.from(await webpResp.arrayBuffer());
    expect(webpBuf.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(webpBuf.subarray(8, 12).toString("ascii")).toBe("WEBP");

    const svgResp = await fetch(`${baseUrl}/api/v1/render/echarts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({
        yaml: SAMPLE_ECHARTS_YAML,
        format: "svg",
        theme: "vintage"
      })
    });
    expect(svgResp.status).toBe(200);
    const svgText = await svgResp.text();
    expect(svgText).toContain("<svg");
    expect(svgText).toContain("季度核心指标趋势");
  }, 60_000);

  it("安全边界拦截：非法主题/像素超限返回 400，超大源码返回 413", async () => {
    const unknownTheme = await fetch(`${baseUrl}/api/v1/render/mermaid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({ code: SAMPLE_MERMAID, theme: "invalid-theme" })
    });
    expect(unknownTheme.status).toBe(400);

    const hugeEdge = await fetch(`${baseUrl}/api/v1/render/echarts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({ yaml: SAMPLE_ECHARTS_YAML, outputWidth: 8000 })
    });
    expect(hugeEdge.status).toBe(400);

    const hugeSrc = await fetch(`${baseUrl}/api/v1/render/mermaid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": "asset-test-key" },
      body: JSON.stringify({ code: `flowchart TD\n${"a".repeat(600 * 1024)}` })
    });
    expect(hugeSrc.status).toBe(413);
  });
});
