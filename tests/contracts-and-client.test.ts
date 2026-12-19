import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import {
  MORPHDOC_ENDPOINTS,
  MORPHDOC_ERROR_CODES,
  parseServerTimingHeader
} from "../src/contracts/index.js";
import {
  MorphdocClientError,
  createMorphdocClient
} from "../src/client/index.js";

describe("morphdoc-server ./contracts 与 ./client", () => {
  it("contracts 与 client 源码零重依赖（不引入 fastify/playwright/markdown-docx/zod）", async () => {
    const contractsSrc = await readFile(new URL("../src/contracts/index.ts", import.meta.url), "utf8");
    const clientSrc = await readFile(new URL("../src/client/index.ts", import.meta.url), "utf8");
    for (const forbidden of ["fastify", "playwright", "markdown-docx", "from \"zod\""]) {
      expect(contractsSrc).not.toContain(forbidden);
      expect(clientSrc).not.toContain(forbidden);
    }
  });

  it("parseServerTimingHeader 准确解析耗时并忽略异常段", () => {
    expect(parseServerTimingHeader("")).toEqual([]);
    expect(parseServerTimingHeader("probe;dur=1.2, media;dur=45.6, total;dur=99.0")).toEqual([
      { name: "probe", durationMs: 1.2 },
      { name: "media", durationMs: 45.6 },
      { name: "total", durationMs: 99 }
    ]);
    expect(MORPHDOC_ENDPOINTS.themeCss("formal-report")).toBe("/api/v1/themes/formal-report/css");
    expect(MORPHDOC_ERROR_CODES.UNAUTHORIZED).toBe("UNAUTHORIZED");
  });

  it("createMorphdocClient 支持 Bearer / X-API-Key 鉴权、Server-Timing 与统一错误解析", async () => {
    const seenHeaders: HeadersInit[] = [];
    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      seenHeaders.push(init?.headers ?? {});
      if (url.endsWith("/api/v1/themes")) {
        return new Response(JSON.stringify({ themes: [{ id: "slate" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
      if (url.endsWith("/api/v1/render/pdf")) {
        return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
          status: 200,
          headers: {
            "content-type": "application/pdf",
            "server-timing": "render;dur=12.5, total;dur=15.0"
          }
        });
      }
      return new Response(
        JSON.stringify({ code: 429, error: "QUEUE_FULL", message: "队列已满", details: ["full"] }),
        {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "5" }
        }
      );
    });

    const client = createMorphdocClient({
      baseUrl: "http://127.0.0.1:8787/",
      apiKey: "secret",
      timeoutMs: 5000,
      fetchImpl: mockFetch as never
    });
    expect(await client.listThemes()).toEqual([{ id: "slate" }]);
    expect((seenHeaders[0] as Record<string, string>).authorization).toBe("Bearer secret");

    const pdf = await client.renderPdf({ markdown: "# hello" });
    expect(pdf.contentType).toBe("application/pdf");
    expect(pdf.timings).toEqual([
      { name: "render", durationMs: 12.5 },
      { name: "total", durationMs: 15 }
    ]);

    try {
      await client.getHealth();
      throw new Error("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(MorphdocClientError);
      const apiErr = err as MorphdocClientError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe("QUEUE_FULL");
      expect(apiErr.retryAfterSeconds).toBe(5);
      expect(apiErr.details).toEqual(["full"]);
    }

    const keyClient = createMorphdocClient({
      baseUrl: "http://127.0.0.1:8787",
      apiKey: "k2",
      authScheme: "x-api-key",
      fetchImpl: mockFetch as never
    });
    await keyClient.listThemes();
    expect((seenHeaders[3] as Record<string, string>)["x-api-key"]).toBe("k2");
  });

  it("subscribeJobEvents 透传 Last-Event-ID、忽略心跳并按序产出事件", async () => {
    let seenLastEventId = "";
    const ssePayload = [
      ": heartbeat\n\n",
      'id: 2\nevent: job_progress\ndata: {"seq":2,"jobId":"j1","status":"running","stage":"printing","progress":60,"message":"打印中","timestamp":"2026-12-19T00:00:00Z"}\n\n',
      'id: 3\nevent: job_progress\ndata: {"seq":3,"jobId":"j1","status":"completed","stage":"done","progress":100,"message":"完成","timestamp":"2026-12-19T00:00:01Z"}\n\n'
    ].join("");
    const mockFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      seenLastEventId = (init?.headers as Record<string, string>)["last-event-id"] ?? "";
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(ssePayload));
          controller.close();
        }
      }), { status: 200, headers: { "content-type": "text/event-stream" } });
    });

    const client = createMorphdocClient({
      baseUrl: "http://127.0.0.1:8787",
      fetchImpl: mockFetch as never
    });
    const events = [];
    for await (const ev of client.subscribeJobEvents("j1", { lastEventId: 1 })) {
      events.push(ev);
    }
    expect(seenLastEventId).toBe("1");
    expect(events.map((e) => e.seq)).toEqual([2, 3]);
    expect(events[1]?.status).toBe("completed");
  });

  it("subscribeJobEvents 兼容 CRLF 分隔符与无尾空行 EOF，且流读取期间支持 AbortSignal 实时中断", async () => {
    const crlfPayload =
      ": heartbeat\r\n\r\n" +
      'id: 1\r\nevent: job_progress\r\ndata: {"seq":1,"jobId":"j2","status":"running","stage":"queued","progress":10,"message":"排队中","timestamp":"2026-12-19T00:00:00Z"}\r\n\r\n' +
      'id: 2\nevent: job_progress\ndata: {"seq":2,"jobId":"j2","status":"completed","stage":"done","progress":100,"message":"完成","timestamp":"2026-12-19T00:00:01Z"}';
    const crlfClient = createMorphdocClient({
      baseUrl: "http://127.0.0.1:8787",
      fetchImpl: vi.fn(async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(crlfPayload));
              controller.close();
            }
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } }
        )
      ) as never
    });
    const crlfEvents = [];
    for await (const ev of crlfClient.subscribeJobEvents("j2")) {
      crlfEvents.push(ev);
    }
    expect(crlfEvents.map((e) => e.seq)).toEqual([1, 2]);

    // 流读取期间触发 external AbortController，确认信号未提前被 cleanup() 断开
    let seenSignal: AbortSignal | undefined;
    const abortCtrl = new AbortController();
    const slowClient = createMorphdocClient({
      baseUrl: "http://127.0.0.1:8787",
      fetchImpl: vi.fn(async (_url: string, init?: RequestInit) => {
        seenSignal = init?.signal ?? undefined;
        return new Response(
          new ReadableStream({
            start(controller) {
              seenSignal?.addEventListener("abort", () => controller.error(new Error("aborted")));
            }
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } }
        );
      }) as never
    });
    const iter = slowClient.subscribeJobEvents("j3", { signal: abortCtrl.signal });
    const nextPromise = iter.next();
    await new Promise((r) => setTimeout(r, 15));
    expect(seenSignal?.aborted).toBe(false);
    abortCtrl.abort();
    await expect(nextPromise).rejects.toThrow("aborted");
    expect(seenSignal?.aborted).toBe(true);
  });
});
