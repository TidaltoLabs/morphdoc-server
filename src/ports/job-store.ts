/**
 * 异步渲染任务状态存储端口（JobStore）：
 * 零依赖默认实现（InMemoryJobStore）与未来分布式实现（Redis 等）共用此标准接口。
 */
import type { RenderStage } from "../formats/output-format.js";

export type JobStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "expired";

export interface JobArtifactSummary {
  fileName: string;
  contentType: string;
  sizeBytes: number;
  pageCount: number;
  bodyPageCount: number;
  themeId: string;
  renderMs: number;
  blockedRequests: number;
  echartsErrors: string[];
  mermaidErrors: string[];
}

export interface JobErrorSummary {
  code: string;
  message: string;
}

export interface RenderJobRecord {
  jobId: string;
  format: string;
  status: JobStatus;
  stage: RenderStage;
  progress: number;
  message: string;
  queuePosition?: number | undefined;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  startedAt?: string | undefined;
  finishedAt?: string | undefined;
  consumeOnce: boolean;
  warnings: string[];
  diagnosticsCount: number;
  timings?: Record<string, number> | undefined;
  artifact?: JobArtifactSummary | undefined;
  error?: JobErrorSummary | undefined;
}

export class JobStoreFullError extends Error {
  readonly statusCode = 429;
  constructor(maxRecords: number) {
    super(`当前活跃或未过期任务数已达上限（${maxRecords}），请稍后重试`);
    this.name = "JobStoreFullError";
  }
}

export interface JobStore {
  create(record: RenderJobRecord): Promise<void>;
  get(jobId: string): Promise<RenderJobRecord | undefined>;
  update(
    jobId: string,
    patch: Partial<Omit<RenderJobRecord, "jobId" | "createdAt">>
  ): Promise<RenderJobRecord | undefined>;
  delete(jobId: string): Promise<boolean>;
  sweepExpired(nowMs?: number): Promise<string[]>;
  count(): Promise<number>;
  close(): Promise<void>;
}
