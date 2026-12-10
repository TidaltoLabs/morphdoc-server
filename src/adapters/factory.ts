/**
 * 存储与事件适配器工厂：
 * 未配置外部驱动时默认实例化零依赖标准端口实现（memory + local-temp）。
 */
import type { ServiceConfig } from "../config.js";
import type { ArtifactStore } from "../ports/artifact-store.js";
import type { JobEventBus } from "../ports/event-bus.js";
import type { JobStore } from "../ports/job-store.js";
import { LocalTempArtifactStore } from "./local-temp-artifact-store.js";
import { InMemoryJobEventBus } from "./memory-event-bus.js";
import { InMemoryJobStore } from "./memory-job-store.js";

export interface StorageRuntime {
  jobStore: JobStore;
  artifactStore: ArtifactStore;
  eventBus: JobEventBus;
}

/** 依据配置构建存储与事件端口实例；默认零依赖开箱即用 */
export function createStorageRuntime(config: ServiceConfig): StorageRuntime {
  if (config.jobStoreDriver !== "memory") {
    throw new Error(
      `不支持的任务存储驱动 "${config.jobStoreDriver}"（当前仅内置 "memory"，Redis 适配器规划于 M05）`
    );
  }
  if (config.artifactStoreDriver !== "local-temp") {
    throw new Error(
      `不支持的产物存储驱动 "${config.artifactStoreDriver}"（当前仅内置 "local-temp"，S3 适配器规划于 M05）`
    );
  }

  return {
    jobStore: new InMemoryJobStore(config.jobMaxRecords),
    artifactStore: new LocalTempArtifactStore(
      config.artifactTempDir,
      config.artifactMaxTotalBytes
    ),
    eventBus: new InMemoryJobEventBus()
  };
}
