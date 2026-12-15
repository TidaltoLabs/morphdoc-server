/**
 * `@tidaltolabs/morphdoc-server` 库模式入口：
 * 导出无头服务工厂、配置加载器、渲染服务、异步任务协调器与存储端口类型，
 * 供嵌入式调试与测试编排直接编程式调用（无自动监听端口副作用）。
 */
export {
  loadConfig,
  parseRemoteImageAllowlist,
  type AssetOutputFormat,
  type RemoteImageAllowlist,
  type ServiceConfig
} from "./config.js";
export {
  AssetService,
  ASSET_RENDER_PRESETS,
  echartsRenderRequestSchema,
  echartsValidateRequestSchema,
  mermaidRenderRequestSchema,
  mermaidValidateRequestSchema,
  type AssetCapabilitiesSnapshot,
  type AssetPresetId,
  type AssetPresetSpec,
  type AssetRenderArtifact,
  type AssetServiceDependencies,
  type EChartsValidationResponse,
  type MermaidValidationResponse
} from "./formats/asset-service.js";
export {
  createMorphdocServer,
  type CreatedServer,
  type ServerDependencies
} from "./server.js";
export {
  RenderService,
  InvalidRenderParamsError,
  PayloadTooLargeError,
  RenderTimeoutError,
  renderRequestSchema,
  type RenderDocumentInput,
  type RenderServiceDependencies
} from "./formats/render-service.js";
export {
  DocxService,
  DocxRuntimeUnavailableError,
  type DocxServiceDependencies
} from "./formats/docx-service.js";
export {
  OutputFormatRegistry,
  UnsupportedFormatError,
  type OutputArtifact,
  type OutputFormatHandler,
  type PreparedDocument,
  type RenderStage
} from "./formats/output-format.js";
export {
  AsyncJobCoordinator,
  JobArtifactGoneError,
  JobArtifactNotReadyError,
  JobNotFoundError,
  type CreateJobInput
} from "./jobs/job-coordinator.js";
export { BrowserPool, type BrowserPoolState } from "./runtime/browser-pool.js";
export { ConcurrencyGate, QueueFullError } from "./runtime/concurrency-gate.js";
export {
  ThemeRegistry,
  ThemeAssetForbiddenError,
  ThemeAssetNotFoundError,
  UnsupportedThemeError,
  type ResolvedThemeBundle,
  type ThemeRecord,
  type ThemeSummary
} from "./themes/theme-registry.js";
export type { JobStore, RenderJobRecord, JobStatus } from "./ports/job-store.js";
export type { ArtifactStore, StoredArtifactEntry } from "./ports/artifact-store.js";
export type { JobEventBus, JobProgressEvent } from "./ports/event-bus.js";
