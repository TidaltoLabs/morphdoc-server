import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createStorageRuntime } from "../src/adapters/factory.js";
import { LocalTempArtifactStore } from "../src/adapters/local-temp-artifact-store.js";
import { InMemoryJobEventBus } from "../src/adapters/memory-event-bus.js";
import { InMemoryJobStore } from "../src/adapters/memory-job-store.js";
import { loadConfig } from "../src/config.js";
import {
  canTransitionJobStatus,
  isTerminalJobStatus
} from "../src/jobs/job-coordinator.js";
import { BrowserPool } from "../src/runtime/browser-pool.js";
import { ArtifactCapacityError } from "../src/ports/artifact-store.js";
import { JobStoreFullError, type JobStatus, type RenderJobRecord } from "../src/ports/job-store.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function makeRecord(id: string, status: JobStatus, expiresAtMs: number): RenderJobRecord {
  const nowIso = new Date().toISOString();
  return {
    jobId: id,
    format: "pdf",
    status,
    stage: status === "completed" ? "completed" : "queued",
    progress: 0,
    message: "msg",
    createdAt: nowIso,
    updatedAt: nowIso,
    expiresAt: new Date(expiresAtMs).toISOString(),
    consumeOnce: false,
    warnings: [],
    diagnosticsCount: 0
  };
}

describe("jobs 状态机约束", () => {
  it("严格校验单向状态迁移并识别终态", async () => {
    expect(canTransitionJobStatus("queued", "running")).toBe(true);
    expect(canTransitionJobStatus("running", "running")).toBe(true);
    expect(canTransitionJobStatus("queued", "cancelled")).toBe(true);
    expect(canTransitionJobStatus("running", "completed")).toBe(true);
    expect(canTransitionJobStatus("running", "failed")).toBe(true);
    expect(canTransitionJobStatus("completed", "expired")).toBe(true);
    expect(canTransitionJobStatus("completed", "completed")).toBe(false);
    expect(canTransitionJobStatus("cancelled", "cancelled")).toBe(false);

    expect(canTransitionJobStatus("completed", "running")).toBe(false);
    expect(canTransitionJobStatus("cancelled", "completed")).toBe(false);
    expect(canTransitionJobStatus("expired", "queued")).toBe(false);

    expect(isTerminalJobStatus("queued")).toBe(false);
    expect(isTerminalJobStatus("running")).toBe(false);
    expect(isTerminalJobStatus("completed")).toBe(true);
    expect(isTerminalJobStatus("failed")).toBe(true);
    expect(isTerminalJobStatus("cancelled")).toBe(true);
    expect(isTerminalJobStatus("expired")).toBe(true);

    // 校验 BrowserPool 生命周期状态与空闲回收不导致 /health/ready 失活
    const pool = new BrowserPool(loadConfig({}));
    expect(pool.getState()).toBe("cold");
    expect(pool.isReadyForTraffic()).toBe(false);
    (pool as unknown as { hasStartedOnce: boolean; state: string }).hasStartedOnce = true;
    (pool as unknown as { state: string }).state = "idle";
    expect(pool.getState()).toBe("idle");
    expect(pool.isReadyForTraffic()).toBe(true);
    await pool.close();
    expect(pool.getState()).toBe("closed");
    expect(pool.isReadyForTraffic()).toBe(false);
  });
});

describe("adapters 零依赖默认实现", () => {
  it("InMemoryJobStore 支持 CRUD、满容淘汰终态、活跃满容拒绝与 TTL 清扫", async () => {
    const store = new InMemoryJobStore(2);
    const future = Date.now() + 60_000;
    const past = Date.now() - 10_000;

    await store.create(makeRecord("job_1", "completed", future));
    await store.create(makeRecord("job_2", "running", future));
    expect(await store.count()).toBe(2);

    // 新建时自动淘汰终态 job_1
    await store.create(makeRecord("job_3", "queued", future));
    expect(await store.get("job_1")).toBeUndefined();
    expect(await store.get("job_2")).toBeDefined();

    // 全为非终态时拒绝再创建
    await expect(store.create(makeRecord("job_4", "queued", future))).rejects.toBeInstanceOf(
      JobStoreFullError
    );

    // 过期清理仅清理已过期的终态记录
    await store.update("job_2", { status: "completed", expiresAt: new Date(past).toISOString() });
    const swept = await store.sweepExpired(Date.now());
    expect(swept).toEqual(["job_2"]);
    await store.close();
  });

  it("LocalTempArtifactStore 隔离存储、强制配额与路径安全校验并清理目录", async () => {
    const base = await mkdtemp(join(tmpdir(), "morphdoc-art-"));
    tempDirs.push(base);

    const store = new LocalTempArtifactStore(base, 20);
    await store.put({
      jobId: "job_abc1",
      fileName: "a.pdf",
      contentType: "application/pdf",
      data: Buffer.from("1234567890"),
      expiresAtMs: Date.now() + 60_000
    });
    expect((await store.getStats()).totalBytes).toBe(10);

    await expect(
      store.put({
        jobId: "job_abc2",
        fileName: "b.pdf",
        contentType: "application/pdf",
        data: Buffer.from("12345678901"),
        expiresAtMs: Date.now() + 60_000
      })
    ).rejects.toBeInstanceOf(ArtifactCapacityError);

    await expect(
      store.put({
        jobId: "../bad",
        fileName: "bad.pdf",
        contentType: "application/pdf",
        data: Buffer.from("1"),
        expiresAtMs: Date.now() + 60_000
      })
    ).rejects.toThrow(/非法/);

    const entry = await store.get("job_abc1");
    expect((await entry?.readBuffer())?.toString("utf-8")).toBe("1234567890");
    await store.close();
    expect((await store.getStats()).count).toBe(0);
  });

  it("InMemoryJobEventBus 支持历史回放上限、订阅取消与工厂驱动检查", async () => {
    const bus = new InMemoryJobEventBus();
    const seen: number[] = [];
    const unsub = bus.subscribe("job_ev1", (ev) => seen.push(ev.seq));
    // 故障订阅者不应阻断后续监听
    bus.subscribe("job_ev1", () => {
      throw new Error("boom");
    });

    for (let i = 0; i < 40; i += 1) {
      bus.publish({
        jobId: "job_ev1",
        status: "running",
        stage: "paginating",
        progress: i,
        message: `step ${i}`
      });
    }
    expect(seen).toHaveLength(40);
    expect(bus.getRecentEvents("job_ev1")).toHaveLength(32);
    unsub();
    await bus.close();

    const rt = createStorageRuntime(loadConfig({}));
    await rt.jobStore.close();
    await rt.artifactStore.close();
    await rt.eventBus.close();

    expect(() =>
      createStorageRuntime(loadConfig({ JOB_STORE_DRIVER: "redis" }))
    ).toThrow(/redis/);
    expect(() =>
      createStorageRuntime(loadConfig({ ARTIFACT_STORE_DRIVER: "s3" }))
    ).toThrow(/s3/);
  });
});
