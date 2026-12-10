/**
 * 零依赖本地隔离临时目录产物存储（LocalTempArtifactStore）：
 * 作为 `ArtifactStore` 端口的默认标准实现，支持单文件安全隔离、总容量上限、TTL 清扫与退出时清零。
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  ArtifactCapacityError,
  type ArtifactStore,
  type StoredArtifactEntry,
  type StoredArtifactInput
} from "../ports/artifact-store.js";

const SAFE_JOB_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

interface StoredMeta {
  jobId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  expiresAtMs: number;
  filePath: string;
}

export class LocalTempArtifactStore implements ArtifactStore {
  private readonly rootDir: string;
  private readonly items = new Map<string, StoredMeta>();
  private totalBytes = 0;
  private initialized = false;

  constructor(
    baseTempDir: string,
    private readonly maxTotalBytes: number
  ) {
    this.rootDir = resolve(baseTempDir, `run-${process.pid}-${randomUUID().slice(0, 8)}`);
  }

  private async ensureRoot(): Promise<void> {
    if (!this.initialized) {
      await mkdir(this.rootDir, { recursive: true, mode: 0o700 });
      this.initialized = true;
    }
  }

  private assertSafeJobId(jobId: string): void {
    if (!SAFE_JOB_ID_RE.test(jobId)) {
      throw new Error(`非法的 jobId 格式：${jobId}`);
    }
  }

  async put(input: StoredArtifactInput): Promise<void> {
    this.assertSafeJobId(input.jobId);
    await this.sweepExpired(Date.now());
    await this.ensureRoot();

    const existing = this.items.get(input.jobId);
    const prevBytes = existing ? existing.sizeBytes : 0;
    const incomingBytes = input.data.byteLength;

    if (this.totalBytes - prevBytes + incomingBytes > this.maxTotalBytes) {
      throw new ArtifactCapacityError();
    }

    const filePath = join(this.rootDir, `${input.jobId}.bin`);
    await writeFile(filePath, input.data, { mode: 0o600 });

    if (existing) {
      this.totalBytes = Math.max(0, this.totalBytes - existing.sizeBytes);
    }
    this.totalBytes += incomingBytes;
    this.items.set(input.jobId, {
      jobId: input.jobId,
      fileName: input.fileName,
      contentType: input.contentType,
      sizeBytes: incomingBytes,
      expiresAtMs: input.expiresAtMs,
      filePath
    });
  }

  async get(jobId: string): Promise<StoredArtifactEntry | undefined> {
    if (!SAFE_JOB_ID_RE.test(jobId)) {
      return undefined;
    }
    const meta = this.items.get(jobId);
    if (!meta) {
      return undefined;
    }
    if (meta.expiresAtMs <= Date.now()) {
      await this.delete(jobId);
      return undefined;
    }
    return {
      jobId: meta.jobId,
      fileName: meta.fileName,
      contentType: meta.contentType,
      sizeBytes: meta.sizeBytes,
      expiresAtMs: meta.expiresAtMs,
      readBuffer: () => readFile(meta.filePath)
    };
  }

  async delete(jobId: string): Promise<boolean> {
    const meta = this.items.get(jobId);
    if (!meta) {
      return false;
    }
    this.items.delete(jobId);
    this.totalBytes = Math.max(0, this.totalBytes - meta.sizeBytes);
    await rm(meta.filePath, { force: true }).catch(() => undefined);
    return true;
  }

  async sweepExpired(nowMs = Date.now()): Promise<string[]> {
    const removed: string[] = [];
    for (const [jobId, meta] of this.items) {
      if (meta.expiresAtMs <= nowMs) {
        await this.delete(jobId);
        removed.push(jobId);
      }
    }
    return removed;
  }

  async getStats(): Promise<{ count: number; totalBytes: number }> {
    return {
      count: this.items.size,
      totalBytes: this.totalBytes
    };
  }

  async close(): Promise<void> {
    this.items.clear();
    this.totalBytes = 0;
    if (this.initialized) {
      await rm(this.rootDir, { recursive: true, force: true }).catch(() => undefined);
      this.initialized = false;
    }
  }
}
