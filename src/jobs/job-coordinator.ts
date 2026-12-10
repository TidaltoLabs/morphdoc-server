/**
 * 异步渲染任务协调器（AsyncJobCoordinator）：
 * - 维护严格单向状态机（queued -> running -> completed/failed/cancelled -> expired）；
 * - 调度 ConcurrencyGate 与 RenderService，实时向 JobEventBus 广播渲染阶段与进度百分比；
 * - 支持全链路 AbortSignal 取消、TTL 自动清扫与下载即焚（consumeOnce）。
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ServiceConfig } from "../config.js";
import { DocxRuntimeUnavailableError } from "../formats/docx-service.js";
import type { RenderStage } from "../formats/output-format.js";
import {
  InvalidRenderParamsError,
  PayloadTooLargeError,
  RenderTimeoutError,
  renderRequestSchema,
  type RenderService
} from "../formats/render-service.js";
import type { ArtifactStore, StoredArtifactEntry } from "../ports/artifact-store.js";
import type { JobEventBus, JobEventListener } from "../ports/event-bus.js";
import type { JobStore, JobStatus, RenderJobRecord } from "../ports/job-store.js";
import { QueueFullError, type ConcurrencyGate } from "../runtime/concurrency-gate.js";
import type { ThemeRegistry } from "../themes/theme-registry.js";

export const createJobRequestSchema = renderRequestSchema.extend({
  format: z.enum(["pdf", "preview-html", "docx"]).default("pdf"),
  consumeOnce: z.boolean().default(false),
  ttlMs: z.number().int().min(5_000).max(86_400_000).optional()
});

export type CreateJobInput = z.infer<typeof createJobRequestSchema>;

const STAGE_PROGRESS_MAP: Record<RenderStage, { progress: number; message: string }> = {
  queued: { progress: 5, message: "任务已入队，等待渲染槽位" },
  parsing: { progress: 15, message: "正在解析 Markdown 与语义文档结构" },
  resolving_assets: { progress: 30, message: "正在校验图片素材与主题样式" },
  rendering_media: { progress: 50, message: "正在无头浏览器中渲染图表与公式" },
  paginating: { progress: 72, message: "正在执行 Paged.js 同源分页排版" },
  printing: { progress: 88, message: "正在生成目标输出文档" },
  saving_artifact: { progress: 95, message: "正在保存并校验输出产物" },
  completed: { progress: 100, message: "渲染已完成，产物可下载" },
  failed: { progress: 100, message: "渲染失败" },
  cancelled: { progress: 100, message: "任务已取消" }
};

const VALID_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  queued: ["running", "cancelled", "failed"],
  running: ["completed", "failed", "cancelled"],
  completed: ["expired"],
  failed: ["expired"],
  cancelled: ["expired"],
  expired: []
};

/** 校验任务状态迁移是否符合有限状态机约束（终态禁止自环） */
export function canTransitionJobStatus(from: JobStatus, to: JobStatus): boolean {
  if (from === to) {
    return !isTerminalJobStatus(from);
  }
  return VALID_TRANSITIONS[from].includes(to);
}

/** 判断任务状态是否已处于不可再执行的终态 */
export function isTerminalJobStatus(status: JobStatus): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "expired"
  );
}

export class JobNotFoundError extends Error {
  readonly statusCode = 404;
  constructor(jobId: string) {
    super(`未找到异步渲染任务：${jobId}`);
    this.name = "JobNotFoundError";
  }
}

export class JobArtifactNotReadyError extends Error {
  readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = "JobArtifactNotReadyError";
  }
}

export class JobArtifactGoneError extends Error {
  readonly statusCode = 410;
  constructor(message = "任务产物已过期或已被阅后即焚清理") {
    super(message);
    this.name = "JobArtifactGoneError";
  }
}

interface ActiveExecution {
  abortController: AbortController;
  waiterId?: string | undefined;
}

export interface JobCoordinatorDeps {
  config: ServiceConfig;
  themes: ThemeRegistry;
  gate: ConcurrencyGate;
  renderService: RenderService;
  jobStore: JobStore;
  artifactStore: ArtifactStore;
  eventBus: JobEventBus;
  getBaseOrigin: () => string;
}

export class AsyncJobCoordinator {
  private readonly activeExecutions = new Map<string, ActiveExecution>();
  private readonly sweepTimer: ReturnType<typeof setInterval>;
  private pendingAcquireCount = 0;

  constructor(private readonly deps: JobCoordinatorDeps) {
    // 定期扫描并清理过期任务与临时产物
    const intervalMs = Math.min(30_000, Math.max(2_000, Math.floor(deps.config.jobTtlMs / 3)));
    this.sweepTimer = setInterval(() => {
      void this.sweepExpired().catch(() => undefined);
    }, intervalMs);
    this.sweepTimer.unref();
  }

  /** 提交异步渲染任务并立即返回任务快照（202） */
  async submit(rawBody: unknown): Promise<RenderJobRecord> {
    const req = createJobRequestSchema.parse(rawBody ?? {});
    const bytes = Buffer.byteLength(req.markdown, "utf8");
    if (bytes > this.deps.config.maxMarkdownBytes) {
      throw new PayloadTooLargeError(bytes, this.deps.config.maxMarkdownBytes);
    }

    // 快速校验显式请求的主题是否存在（若从 Front Matter 指定则在异步阶段再完整解析）
    const explicitTheme =
      req.theme ??
      (typeof req.exportConfig?.themeId === "string"
        ? req.exportConfig.themeId
        : undefined);
    if (explicitTheme) {
      await this.deps.themes.getThemeSummary(explicitTheme);
    }

    // 前置并发+排队容量检查：满队直接拒绝为 HTTP 429，避免先返回 202 再异步失败
    const gateStats = this.deps.gate.getStats();
    const occupied = gateStats.active + gateStats.queued + this.pendingAcquireCount;
    if (occupied >= gateStats.maxConcurrent + gateStats.maxQueue) {
      throw new QueueFullError();
    }

    const jobId = `job_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const now = Date.now();
    const ttlMs = req.ttlMs ?? this.deps.config.jobTtlMs;
    const nowIso = new Date(now).toISOString();

    const record: RenderJobRecord = {
      jobId,
      format: req.format,
      status: "queued",
      stage: "queued",
      progress: STAGE_PROGRESS_MAP.queued.progress,
      message: STAGE_PROGRESS_MAP.queued.message,
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: new Date(now + ttlMs).toISOString(),
      consumeOnce: req.consumeOnce,
      warnings: [],
      diagnosticsCount: 0
    };

    await this.deps.jobStore.create(record);
    this.deps.eventBus.publish({
      jobId,
      status: "queued",
      stage: "queued",
      progress: record.progress,
      message: record.message
    });

    const abortController = new AbortController();
    this.activeExecutions.set(jobId, { abortController });
    this.pendingAcquireCount += 1;

    // 异步调度后台执行，不阻塞 HTTP 202 返回
    queueMicrotask(() => {
      void this.runJob(jobId, rawBody, req.format, ttlMs, abortController);
    });

    return record;
  }

  private async runJob(
    jobId: string,
    rawBody: unknown,
    format: "pdf" | "preview-html" | "docx",
    ttlMs: number,
    outerController: AbortController
  ): Promise<void> {
    const timeoutController = new AbortController();
    const timeoutTimer = setTimeout(() => {
      timeoutController.abort(new RenderTimeoutError(this.deps.config.pdfTimeoutMs));
    }, this.deps.config.pdfTimeoutMs);

    const signal = AbortSignal.any([outerController.signal, timeoutController.signal]);
    let release: (() => void) | null = null;

    const emitStage = async (
      status: JobStatus,
      stage: RenderStage,
      extra?: Partial<Omit<RenderJobRecord, "jobId" | "createdAt">>
    ) => {
      const current = await this.deps.jobStore.get(jobId);
      if (!current || !canTransitionJobStatus(current.status, status)) {
        return;
      }
      const meta = STAGE_PROGRESS_MAP[stage];
      const updated = await this.deps.jobStore.update(jobId, {
        status,
        stage,
        progress: meta.progress,
        message: extra?.message ?? meta.message,
        updatedAt: new Date().toISOString(),
        ...extra
      });
      if (updated) {
        this.deps.eventBus.publish({
          jobId,
          status: updated.status,
          stage: updated.stage,
          progress: updated.progress,
          message: updated.message,
          ...(updated.queuePosition !== undefined
            ? { queuePosition: updated.queuePosition }
            : {})
        });
      }
    };

    let releasedPendingSlot = false;
    const markAcquireEntered = () => {
      if (!releasedPendingSlot) {
        releasedPendingSlot = true;
        this.pendingAcquireCount = Math.max(0, this.pendingAcquireCount - 1);
      }
    };

    try {
      release = await this.deps.gate.acquire(signal, (waiterId, position) => {
        markAcquireEntered();
        const exec = this.activeExecutions.get(jobId);
        if (exec) {
          exec.waiterId = waiterId;
        }
        void this.deps.jobStore.update(jobId, {
          queuePosition: position,
          updatedAt: new Date().toISOString()
        });
        this.deps.eventBus.publish({
          jobId,
          status: "queued",
          stage: "queued",
          progress: STAGE_PROGRESS_MAP.queued.progress,
          message: `正在排队等待渲染槽位（当前第 ${position} 位）`,
          queuePosition: position
        });
      });
      markAcquireEntered();

      signal.throwIfAborted();

      const startedAt = new Date().toISOString();
      await emitStage("running", "parsing", {
        startedAt,
        queuePosition: undefined
      });

      const target = format === "pdf" ? "pdf" : format === "docx" ? "docx" : "preview";
      const prepared = await this.deps.renderService.prepareDocument(
        rawBody,
        target,
        async (stage) => {
          if (stage !== "parsing") {
            await emitStage("running", stage);
          }
        },
        signal
      );

      signal.throwIfAborted();

      const artifact = await this.deps.renderService.executeWithPermit(
        format,
        prepared,
        {
          baseOrigin: this.deps.getBaseOrigin(),
          signal,
          onStage: async (stage) => {
            await emitStage("running", stage);
          }
        }
      );

      signal.throwIfAborted();
      await emitStage("running", "saving_artifact");

      const finishMs = Date.now();
      const expiresAtMs = finishMs + ttlMs;
      await this.deps.artifactStore.put({
        jobId,
        fileName: artifact.fileName,
        contentType: artifact.contentType,
        data: artifact.data,
        expiresAtMs
      });

      // 落盘期间或落盘后如已被取消/删单，立即清除孤儿产物并退出
      const beforeComplete = await this.deps.jobStore.get(jobId);
      if (
        outerController.signal.aborted ||
        !beforeComplete ||
        isTerminalJobStatus(beforeComplete.status)
      ) {
        await this.deps.artifactStore.delete(jobId).catch(() => undefined);
        if (outerController.signal.aborted) {
          throw outerController.signal.reason ?? new DOMException("任务已被取消", "AbortError");
        }
        return;
      }

      await emitStage("completed", "completed", {
        finishedAt: new Date(finishMs).toISOString(),
        expiresAt: new Date(expiresAtMs).toISOString(),
        warnings: artifact.warnings,
        diagnosticsCount: artifact.diagnostics.length,
        timings: artifact.timings,
        artifact: {
          fileName: artifact.fileName,
          contentType: artifact.contentType,
          sizeBytes: artifact.data.byteLength,
          pageCount: artifact.pageCount,
          bodyPageCount: artifact.bodyPageCount,
          themeId: artifact.themeId,
          renderMs: artifact.renderMs,
          blockedRequests: artifact.blockedRequests,
          echartsErrors: artifact.echartsErrors,
          mermaidErrors: artifact.mermaidErrors
        }
      });
    } catch (error) {
      markAcquireEntered();
      const finishIso = new Date().toISOString();
      if (outerController.signal.aborted) {
        await this.deps.artifactStore.delete(jobId).catch(() => undefined);
        await emitStage("cancelled", "cancelled", {
          finishedAt: finishIso,
          queuePosition: undefined,
          message: "任务已被取消"
        });
      } else if (
        timeoutController.signal.aborted &&
        timeoutController.signal.reason instanceof RenderTimeoutError
      ) {
        await emitStage("failed", "failed", {
          finishedAt: finishIso,
          queuePosition: undefined,
          message: timeoutController.signal.reason.message,
          error: {
            code: "RENDER_TIMEOUT",
            message: timeoutController.signal.reason.message
          }
        });
      } else {
        const message =
          error instanceof Error ? error.message : "异步渲染任务执行异常";
        const code =
          error instanceof QueueFullError
            ? "QUEUE_FULL"
            : error instanceof InvalidRenderParamsError
              ? "BAD_REQUEST"
              : error instanceof PayloadTooLargeError
                ? "PAYLOAD_TOO_LARGE"
                : error instanceof DocxRuntimeUnavailableError
                  ? error.code
                  : "RENDER_FAILED";
        await emitStage("failed", "failed", {
          finishedAt: finishIso,
          queuePosition: undefined,
          message,
          error: { code, message }
        });
      }
    } finally {
      markAcquireEntered();
      clearTimeout(timeoutTimer);
      release?.();
      this.activeExecutions.delete(jobId);
    }
  }

  /** 查询单个任务当前状态与实时排队位次 */
  async getJob(jobId: string): Promise<RenderJobRecord> {
    const rec = await this.deps.jobStore.get(jobId);
    if (!rec) {
      throw new JobNotFoundError(jobId);
    }

    if (rec.status === "queued") {
      const exec = this.activeExecutions.get(jobId);
      if (exec?.waiterId) {
        const pos = this.deps.gate.getQueuePosition(exec.waiterId);
        if (pos !== undefined) {
          rec.queuePosition = pos;
        }
      }
    }

    if (
      isTerminalJobStatus(rec.status) &&
      rec.status !== "expired" &&
      Date.parse(rec.expiresAt) <= Date.now()
    ) {
      await this.deps.artifactStore.delete(jobId);
      const expired = await this.deps.jobStore.update(jobId, {
        status: "expired",
        updatedAt: new Date().toISOString()
      });
      return expired ?? rec;
    }

    return rec;
  }

  /** 获取任务输出产物（支持阅后即焚消费） */
  async consumeArtifact(
    jobId: string,
    consumeOverride?: boolean
  ): Promise<{
    record: RenderJobRecord;
    entry: StoredArtifactEntry;
    data: Buffer;
    consumed: boolean;
  }> {
    const rec = await this.getJob(jobId);
    if (rec.status === "queued" || rec.status === "running") {
      throw new JobArtifactNotReadyError("任务仍在渲染中，产物尚未就绪");
    }
    if (rec.status === "failed" || rec.status === "cancelled") {
      throw new JobArtifactNotReadyError(
        `任务状态为 ${rec.status}，无法获取产物`
      );
    }
    if (rec.status === "expired") {
      throw new JobArtifactGoneError();
    }

    const entry = await this.deps.artifactStore.get(jobId);
    if (!entry) {
      await this.deps.jobStore.update(jobId, {
        status: "expired",
        updatedAt: new Date().toISOString()
      });
      throw new JobArtifactGoneError();
    }

    const data = await entry.readBuffer();
    const shouldConsume = consumeOverride ?? rec.consumeOnce;
    if (shouldConsume) {
      await this.deps.artifactStore.delete(jobId);
      await this.deps.jobStore.update(jobId, {
        status: "expired",
        updatedAt: new Date().toISOString()
      });
    }

    return { record: rec, entry, data, consumed: shouldConsume };
  }

  /** 取消排队/运行中任务，或删除已结束任务记录及产物 */
  async cancelOrDelete(jobId: string): Promise<RenderJobRecord> {
    const rec = await this.getJob(jobId);
    const active = this.activeExecutions.get(jobId);

    if (active && (rec.status === "queued" || rec.status === "running")) {
      active.abortController.abort(new Error("用户请求取消任务"));
      await this.deps.artifactStore.delete(jobId).catch(() => undefined);
      const latest = await this.deps.jobStore.get(jobId);
      if (latest && canTransitionJobStatus(latest.status, "cancelled")) {
        const updated = await this.deps.jobStore.update(jobId, {
          status: "cancelled",
          stage: "cancelled",
          progress: 100,
          message: "任务已被取消",
          finishedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          queuePosition: undefined
        });
        if (updated) {
          this.deps.eventBus.publish({
            jobId,
            status: "cancelled",
            stage: "cancelled",
            progress: 100,
            message: "任务已被取消"
          });
          return updated;
        }
      }
      if (latest) {
        return latest;
      }
    }

    await this.deps.artifactStore.delete(jobId);
    const expired = await this.deps.jobStore.update(jobId, {
      status: "expired",
      updatedAt: new Date().toISOString()
    });
    return expired ?? rec;
  }

  /** 订阅指定任务的进度事件流（先返回近期历史用于对齐状态） */
  async subscribeEvents(
    jobId: string,
    listener: JobEventListener
  ): Promise<{
    record: RenderJobRecord;
    history: ReturnType<JobEventBus["getRecentEvents"]>;
    unsubscribe: () => void;
  }> {
    const record = await this.getJob(jobId);
    const history = this.deps.eventBus.getRecentEvents(jobId);
    const unsubscribe = this.deps.eventBus.subscribe(jobId, listener);
    return { record, history, unsubscribe };
  }

  /** 清理过期任务与临时产物 */
  async sweepExpired(nowMs = Date.now()): Promise<number> {
    const [expiredArtifacts, expiredJobs] = await Promise.all([
      this.deps.artifactStore.sweepExpired(nowMs),
      this.deps.jobStore.sweepExpired(nowMs)
    ]);
    for (const id of new Set([...expiredArtifacts, ...expiredJobs])) {
      this.deps.eventBus.clearJob(id);
    }
    return Math.max(expiredArtifacts.length, expiredJobs.length);
  }

  /** 关闭协调器并清扫全部活跃任务与临时产物 */
  async close(): Promise<void> {
    clearInterval(this.sweepTimer);
    for (const exec of this.activeExecutions.values()) {
      exec.abortController.abort(new Error("服务正在关闭"));
    }
    this.activeExecutions.clear();
    await Promise.all([
      this.deps.jobStore.close(),
      this.deps.artifactStore.close(),
      this.deps.eventBus.close()
    ]);
  }
}
