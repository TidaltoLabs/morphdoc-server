/**
 * 零依赖内存 KV 任务存储（InMemoryJobStore）：
 * 作为 `JobStore` 端口的默认标准实现，支持容量上限防护、过期清理与终态条目回收。
 */
import {
  JobStoreFullError,
  type JobStore,
  type RenderJobRecord
} from "../ports/job-store.js";

function isTerminalStatus(status: RenderJobRecord["status"]): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "expired"
  );
}

export class InMemoryJobStore implements JobStore {
  private readonly records = new Map<string, RenderJobRecord>();

  constructor(private readonly maxRecords: number) {
    if (!Number.isInteger(maxRecords) || maxRecords < 1) {
      throw new RangeError("maxRecords 必须是正整数");
    }
  }

  async create(record: RenderJobRecord): Promise<void> {
    await this.sweepExpired(Date.now());
    if (this.records.size >= this.maxRecords) {
      // 优先淘汰最早完成的终态记录，腾出空间
      let evicted = false;
      for (const [id, existing] of this.records) {
        if (isTerminalStatus(existing.status)) {
          this.records.delete(id);
          evicted = true;
          break;
        }
      }
      if (!evicted || this.records.size >= this.maxRecords) {
        throw new JobStoreFullError(this.maxRecords);
      }
    }
    this.records.set(record.jobId, structuredClone(record));
  }

  async get(jobId: string): Promise<RenderJobRecord | undefined> {
    const rec = this.records.get(jobId);
    return rec ? structuredClone(rec) : undefined;
  }

  async update(
    jobId: string,
    patch: Partial<Omit<RenderJobRecord, "jobId" | "createdAt">>
  ): Promise<RenderJobRecord | undefined> {
    const existing = this.records.get(jobId);
    if (!existing) {
      return undefined;
    }
    const next: RenderJobRecord = {
      ...existing,
      ...patch,
      jobId: existing.jobId,
      createdAt: existing.createdAt
    };
    this.records.set(jobId, next);
    return structuredClone(next);
  }

  async delete(jobId: string): Promise<boolean> {
    return this.records.delete(jobId);
  }

  async sweepExpired(nowMs = Date.now()): Promise<string[]> {
    const expiredIds: string[] = [];
    for (const [jobId, rec] of this.records) {
      if (!isTerminalStatus(rec.status)) {
        continue;
      }
      const exp = Date.parse(rec.expiresAt);
      if (Number.isFinite(exp) && exp <= nowMs) {
        this.records.delete(jobId);
        expiredIds.push(jobId);
      }
    }
    return expiredIds;
  }

  async count(): Promise<number> {
    return this.records.size;
  }

  async close(): Promise<void> {
    this.records.clear();
  }
}
