import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createMorphdocServer, type CreatedServer } from "../src/server.js";

describe("M02 真实 Chromium 异步任务、SSE 过程观测与取消集成测试", () => {
  let ctx: CreatedServer;
  let baseUrl = "";

  beforeAll(async () => {
    const config = loadConfig({
      HOST: "127.0.0.1",
      PORT: "0",
      PDF_CONCURRENCY: "1",
      PDF_MAX_QUEUE: "4",
      PDF_TIMEOUT_MS: "60000",
      JOB_TTL_MS: "60000"
    });
    ctx = createMorphdocServer({ config, logger: false });
    await ctx.app.listen({ host: "127.0.0.1", port: 0 });
    baseUrl = ctx.getLoopbackOrigin();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it("提交 PDF 异步任务并通过 SSE 接收阶段流直至完成下载", async () => {
    const submitResp = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: "# 异步 PDF 任务\n\n包含 $x+y=z$ 公式与中文正文。",
        theme: "formal-report",
        format: "pdf",
        fileName: "异步输出.md"
      })
    });
    expect(submitResp.status).toBe(202);
    const created = (await submitResp.json()) as { jobId: string; status: string };
    expect(created.jobId).toMatch(/^job_/);
    expect(submitResp.headers.get("location")).toBe(`/api/v1/jobs/${created.jobId}`);

    // 消费 SSE 事件流，验证至少收到阶段变化及最终 completed 事件
    const sseResp = await fetch(`${baseUrl}/api/v1/jobs/${created.jobId}/events`);
    expect(sseResp.status).toBe(200);
    expect(sseResp.headers.get("content-type")).toContain("text/event-stream");
    const sseBody = await sseResp.text();
    const stages = Array.from(sseBody.matchAll(/"stage":"([^"]+)"/g)).map((m) => m[1]);
    expect(stages).toContain("completed");
    expect(stages.some((s) => s === "paginating" || s === "printing")).toBe(true);

    // 查询任务最终状态
    const statusResp = await fetch(`${baseUrl}/api/v1/jobs/${created.jobId}`);
    expect(statusResp.status).toBe(200);
    const statusJson = (await statusResp.json()) as {
      status: string;
      progress: number;
      artifact?: { sizeBytes: number; pageCount: number };
    };
    expect(statusJson.status).toBe("completed");
    expect(statusJson.progress).toBe(100);
    expect(statusJson.artifact?.pageCount).toBeGreaterThanOrEqual(1);

    // 下载成品 PDF
    const artResp = await fetch(`${baseUrl}/api/v1/jobs/${created.jobId}/artifact`);
    expect(artResp.status).toBe(200);
    expect(artResp.headers.get("content-type")).toContain("application/pdf");
    const pdfBuf = Buffer.from(await artResp.arrayBuffer());
    expect(pdfBuf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("支持 consumeOnce 阅后即焚与 preview-html 异步产物输出", async () => {
    const submitResp = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown: "# 阅后即焚预览",
        format: "preview-html",
        consumeOnce: true
      })
    });
    expect(submitResp.status).toBe(202);
    const { jobId } = (await submitResp.json()) as { jobId: string };

    // 轮询等待完成
    let finalStatus = "queued";
    for (let i = 0; i < 60; i += 1) {
      const r = await fetch(`${baseUrl}/api/v1/jobs/${jobId}`);
      const d = (await r.json()) as { status: string };
      finalStatus = d.status;
      if (finalStatus === "completed" || finalStatus === "failed") break;
      await new Promise((res) => setTimeout(res, 50));
    }
    expect(finalStatus).toBe("completed");

    // 第一次下载成功
    const first = await fetch(`${baseUrl}/api/v1/jobs/${jobId}/artifact`);
    expect(first.status).toBe(200);
    expect(await first.text()).toContain("pagedjs_page");

    // 第二次下载触发 410 Gone
    const second = await fetch(`${baseUrl}/api/v1/jobs/${jobId}/artifact`);
    expect(second.status).toBe(410);
  });

  it("支持取消排队任务、对未完成产物返回 409、对未知任务返回 404", async () => {
    const missing = await fetch(`${baseUrl}/api/v1/jobs/job_missing_0001`);
    expect(missing.status).toBe(404);

    // 先占用唯一并发槽位
    const j1 = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown: "# 占位任务\n\n正文", format: "pdf" })
    });
    const { jobId: id1 } = (await j1.json()) as { jobId: string };

    // 第二个任务入队后立即查询产物（409）并取消（DELETE）
    const j2 = await fetch(`${baseUrl}/api/v1/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown: "# 待取消任务", format: "pdf" })
    });
    const { jobId: id2 } = (await j2.json()) as { jobId: string };

    const notReady = await fetch(`${baseUrl}/api/v1/jobs/${id2}/artifact`);
    expect(notReady.status).toBe(409);

    const delResp = await fetch(`${baseUrl}/api/v1/jobs/${id2}`, {
      method: "DELETE"
    });
    expect(delResp.status).toBe(200);
    const delJson = (await delResp.json()) as { status: string };
    expect(["cancelled", "expired"]).toContain(delJson.status);

    // 等待第一个任务自然收尾并确认并发槽位归零
    for (let i = 0; i < 60; i += 1) {
      const r = await fetch(`${baseUrl}/api/v1/jobs/${id1}`);
      const d = (await r.json()) as { status: string };
      if (d.status === "completed") break;
      await new Promise((res) => setTimeout(res, 50));
    }
    expect(ctx.gate.getStats().active).toBe(0);
    expect(ctx.gate.getStats().queued).toBe(0);
  });
});
