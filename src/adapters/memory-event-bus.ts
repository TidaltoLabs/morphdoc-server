/**
 * 零依赖内存事件总线（InMemoryJobEventBus）：
 * 保留单任务近期阶段历史（默认 32 条）以支持 SSE 迟连回放与多客户端同步观测。
 */
import type {
  JobEventBus,
  JobEventListener,
  JobProgressEvent
} from "../ports/event-bus.js";

const MAX_HISTORY_PER_JOB = 32;

export class InMemoryJobEventBus implements JobEventBus {
  private readonly history = new Map<string, JobProgressEvent[]>();
  private readonly listeners = new Map<string, Set<JobEventListener>>();
  private readonly seqByJob = new Map<string, number>();

  publish(
    event: Omit<JobProgressEvent, "seq" | "timestamp">
  ): JobProgressEvent {
    const nextSeq = (this.seqByJob.get(event.jobId) ?? 0) + 1;
    this.seqByJob.set(event.jobId, nextSeq);

    const fullEvent: JobProgressEvent = {
      ...event,
      seq: nextSeq,
      timestamp: new Date().toISOString()
    };

    let list = this.history.get(event.jobId);
    if (!list) {
      list = [];
      this.history.set(event.jobId, list);
    }
    list.push(fullEvent);
    if (list.length > MAX_HISTORY_PER_JOB) {
      list.shift();
    }

    const subs = this.listeners.get(event.jobId);
    if (subs) {
      for (const listener of Array.from(subs)) {
        try {
          listener(fullEvent);
        } catch {
          // 忽略单个订阅方异常，避免影响状态主流程
        }
      }
    }

    return fullEvent;
  }

  getRecentEvents(jobId: string): readonly JobProgressEvent[] {
    return this.history.get(jobId) ?? [];
  }

  subscribe(jobId: string, listener: JobEventListener): () => void {
    let subs = this.listeners.get(jobId);
    if (!subs) {
      subs = new Set();
      this.listeners.set(jobId, subs);
    }
    subs.add(listener);

    return () => {
      const current = this.listeners.get(jobId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(jobId);
      }
    };
  }

  clearJob(jobId: string): void {
    this.history.delete(jobId);
    this.listeners.delete(jobId);
    this.seqByJob.delete(jobId);
  }

  async close(): Promise<void> {
    this.history.clear();
    this.listeners.clear();
    this.seqByJob.clear();
  }
}
