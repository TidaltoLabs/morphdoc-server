/**
 * 异步任务进度事件总线端口（JobEventBus）：
 * 驱动 SSE 实时阶段流，同时作为未来 M05 Webhook 回调订阅器的标准挂载点。
 */
import type { RenderStage } from "../formats/output-format.js";
import type { JobStatus } from "./job-store.js";

export interface JobProgressEvent {
  seq: number;
  jobId: string;
  status: JobStatus;
  stage: RenderStage;
  progress: number;
  message: string;
  queuePosition?: number | undefined;
  timestamp: string;
}

export type JobEventListener = (event: JobProgressEvent) => void;

export interface JobEventBus {
  publish(event: Omit<JobProgressEvent, "seq" | "timestamp">): JobProgressEvent;
  getRecentEvents(jobId: string): readonly JobProgressEvent[];
  subscribe(jobId: string, listener: JobEventListener): () => void;
  clearJob(jobId: string): void;
  close(): Promise<void>;
}
