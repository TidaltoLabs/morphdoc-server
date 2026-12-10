/**
 * 异步任务产物存储端口（ArtifactStore）：
 * 零依赖默认实现（LocalTempArtifactStore）与未来对象存储（S3/MinIO 等）共用此标准接口。
 */

export interface StoredArtifactInput {
  jobId: string;
  fileName: string;
  contentType: string;
  data: Buffer;
  expiresAtMs: number;
}

export interface StoredArtifactEntry {
  jobId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  expiresAtMs: number;
  readBuffer(): Promise<Buffer>;
}

export class ArtifactCapacityError extends Error {
  readonly statusCode = 507;
  constructor(message = "临时产物存储空间已达配额上限") {
    super(message);
    this.name = "ArtifactCapacityError";
  }
}

export interface ArtifactStore {
  put(input: StoredArtifactInput): Promise<void>;
  get(jobId: string): Promise<StoredArtifactEntry | undefined>;
  delete(jobId: string): Promise<boolean>;
  sweepExpired(nowMs?: number): Promise<string[]>;
  getStats(): Promise<{ count: number; totalBytes: number }>;
  close(): Promise<void>;
}
