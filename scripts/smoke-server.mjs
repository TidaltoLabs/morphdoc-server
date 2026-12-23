/**
 * morphdoc-server 全链路端到端冒烟验证脚本：
 * 启动真实 `node dist/index.js` HTTP 进程（随机端口 + API Key），依次验证：
 * 1. /health 健康探针与未鉴权 401 拦截；
 * 2. /api/v1/themes 枚举全部 15 套内置主题；
 * 3. 同步 POST /api/v1/render/pdf 生成并验证 %PDF- 魔数；
 * 4. 异步 POST /api/v1/jobs -> SSE /events -> 下载 /artifact?consume=true -> 二次下载 410。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");

function allocateFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr !== "object") {
        srv.close(() => reject(new Error("无法分配空闲端口")));
        return;
      }
      const { port } = addr;
      srv.close(() => resolvePort(port));
    });
  });
}

async function waitForServerReady(baseUrl, child) {
  for (let i = 0; i < 60; i += 1) {
    if (child.exitCode !== null) {
      throw new Error(`服务进程提前退出（exitCode=${child.exitCode}）`);
    }
    try {
      const resp = await fetch(`${baseUrl}/health`);
      if (resp.status === 200) {
        return;
      }
    } catch {
      // 等待服务就绪
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("等待服务就绪超时");
}

const port = await allocateFreePort();
const apiKey = "smoke-key-2026";
const baseUrl = `http://127.0.0.1:${port}`;

const child = spawn(process.execPath, ["dist/cli.js"], {
  cwd: rootDir,
  env: {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: String(port),
    API_KEY: apiKey,
    AUTH_EXEMPT_HEALTH: "true",
    PDF_CONCURRENCY: "1",
    PDF_MAX_QUEUE: "4"
  },
  stdio: ["ignore", "pipe", "pipe"]
});

let stderrLog = "";
child.stderr.on("data", (chunk) => {
  stderrLog += chunk.toString();
});

try {
  await waitForServerReady(baseUrl, child);

  // 1. 鉴权拦截校验
  const unauthResp = await fetch(`${baseUrl}/api/v1/themes`);
  assert.equal(unauthResp.status, 401, "未携 Key 请求必须返回 401");

  // 2. 能力清单与主题目录校验
  const capResp = await fetch(`${baseUrl}/api/v1/capabilities`, {
    headers: { Authorization: `Bearer ${apiKey}` }
  });
  assert.equal(capResp.status, 200);
  const caps = await capResp.json();
  assert.ok(Array.isArray(caps.formats) && caps.formats.includes("docx"), "应注册 docx 格式处理器");
  assert.ok(caps.docx && typeof caps.docx.status === "string", "capabilities 应返回 docx 运行时状态");
  assert.ok(
    caps.html &&
      Array.isArray(caps.html.docxHtmlModes) &&
      caps.html.docxHtmlModes.includes("auto") &&
      caps.html.docxHtmlModes.includes("snapshot") &&
      caps.html.docxHtmlModes.includes("raw-text"),
    "capabilities 应暴露 html.docxHtmlModes 三模式"
  );
  assert.ok(caps.assets && Array.isArray(caps.assets.formats) && caps.assets.formats.includes("png"), "capabilities 应声明 assets 图表渲染能力");

  // 2.5 安全 HTML /api/v1/render/document 冒烟（含 XSS 拦截与代码围栏保留）
  const htmlDocResp = await fetch(`${baseUrl}/api/v1/render/document`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      markdown: [
        "```html",
        "<script>alert(1)</script>",
        "```",
        "",
        "```html preview",
        "<style>.smoke-card { color: #1f5463; padding: 8px; }</style>",
        '<div class="smoke-card">安全 HTML 冒烟卡片</div>',
        "```",
        "",
        '<img src="http://127.0.0.1/blocked.png" onerror="alert(2)">'
      ].join("\n")
    })
  });
  assert.equal(htmlDocResp.status, 200);
  const htmlDoc = await htmlDocResp.json();
  assert.ok(htmlDoc.articleHtml.includes('data-md-html-root="true"'), "render/document 应输出 data-md-html-root");
  assert.ok(!htmlDoc.bodyHtml.includes("<script"), "render/document 不得残留 <script");
  assert.ok(!htmlDoc.bodyHtml.includes("onerror"), "render/document 不得残留 onerror");
  assert.ok(htmlDoc.bodyHtml.includes("md-html-block"), "显式 html preview 围栏应渲染为 scoped 块");

  const themesResp = await fetch(`${baseUrl}/api/v1/themes`, {
    headers: { Authorization: `Bearer ${apiKey}` }
  });
  assert.equal(themesResp.status, 200);
  const { themes } = await themesResp.json();
  assert.equal(themes.length, 15, "应内置全部 15 套官方主题");

  // 3. 同步 PDF 渲染校验（覆盖公式、Scoped HTML 卡片与 details）
  const syncResp = await fetch(`${baseUrl}/api/v1/render/pdf`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": apiKey
    },
    body: JSON.stringify({
      markdown: [
        "# 冒烟验证",
        "",
        "支持 $a^2+b^2=c^2$ 与中文排版。",
        "",
        "```html preview",
        "<style>.pdf-smoke { border: 1px solid #cbd5e1; padding: 8px; }</style>",
        '<div class="pdf-smoke">PDF 安全 HTML 卡片</div>',
        "```",
        "",
        "<details><summary>附录</summary><p>PDF 默认展开</p></details>"
      ].join("\n"),
      theme: "slate"
    })
  });
  assert.equal(syncResp.status, 200);
  assert.equal(syncResp.headers.get("x-echarts-error-count"), "0");
  assert.equal(syncResp.headers.get("x-mermaid-error-count"), "0");
  const syncPdf = Buffer.from(await syncResp.arrayBuffer());
  assert.equal(syncPdf.subarray(0, 5).toString("ascii"), "%PDF-");

  // 4. 异步任务 + SSE + 阅后即焚校验
  const jobResp = await fetch(`${baseUrl}/api/v1/jobs`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      markdown: "# 异步冒烟报告\n\n正文段落。",
      theme: "formal-feasibility",
      format: "pdf"
    })
  });
  assert.equal(jobResp.status, 202);
  const { jobId } = await jobResp.json();

  const sseResp = await fetch(`${baseUrl}/api/v1/jobs/${jobId}/events`, {
    headers: { Authorization: `Bearer ${apiKey}` }
  });
  assert.equal(sseResp.status, 200);
  const sseText = await sseResp.text();
  assert.ok(sseText.includes('"status":"completed"'), "SSE 应包含 completed 事件");

  const artResp = await fetch(`${baseUrl}/api/v1/jobs/${jobId}/artifact?consume=true`, {
    headers: { "X-API-Key": apiKey }
  });
  assert.equal(artResp.status, 200);
  const asyncPdf = Buffer.from(await artResp.arrayBuffer());
  assert.equal(asyncPdf.subarray(0, 5).toString("ascii"), "%PDF-");

  const afterConsume = await fetch(`${baseUrl}/api/v1/jobs/${jobId}/artifact`, {
    headers: { "X-API-Key": apiKey }
  });
  assert.equal(afterConsume.status, 410, "阅后即焚二次下载应返回 410");

  // 5. 零浏览器图表校验与超分 PNG 直出校验
  const mmdValResp = await fetch(`${baseUrl}/api/v1/validate/mermaid`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": apiKey },
    body: JSON.stringify({ code: "flowchart LR\nA[开始]-->B[结束]", theme: "aurora-glass" })
  });
  assert.equal(mmdValResp.status, 200);
  const mmdVal = await mmdValResp.json();
  assert.equal(mmdVal.valid, true);

  const mmdPngResp = await fetch(`${baseUrl}/api/v1/render/mermaid`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": apiKey },
    body: JSON.stringify({
      code: "flowchart LR\nA[开始]-->B[结束]",
      preset: "im-card",
      theme: "aurora-glass"
    })
  });
  assert.equal(mmdPngResp.status, 200);
  const mmdPng = Buffer.from(await mmdPngResp.arrayBuffer());
  assert.equal(mmdPng.subarray(0, 4).toString("hex"), "89504e47");

  const ecPngResp = await fetch(`${baseUrl}/api/v1/render/echarts`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": apiKey },
    body: JSON.stringify({
      yaml: "version: 1\noption:\n  xAxis:\n    type: category\n    data: [A, B]\n  yAxis:\n    type: value\n  series:\n    - type: bar\n      data: [10, 20]",
      theme: "midnight-glass",
      scale: 2
    })
  });
  assert.equal(ecPngResp.status, 200);
  const ecPng = Buffer.from(await ecPngResp.arrayBuffer());
  assert.equal(ecPng.subarray(0, 4).toString("hex"), "89504e47");

  console.log(
    JSON.stringify({
      ok: true,
      themesCount: themes.length,
      syncPdfBytes: syncPdf.byteLength,
      asyncPdfBytes: asyncPdf.byteLength,
      mermaidPngBytes: mmdPng.byteLength,
      echartsPngBytes: ecPng.byteLength
    })
  );
} catch (error) {
  console.error("冒烟测试失败:", error);
  if (stderrLog) {
    console.error("服务 stderr:\n", stderrLog);
  }
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
  await new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolveExit();
    }, 3000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolveExit();
    });
  });
}
