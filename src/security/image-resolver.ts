/**
 * 受控图片资源解析与防 SSRF 预抓取模块（薄委托层）：
 * 全部核心实现已统一内收至 `@tidaltolabs/markdown-document/node`，
 * 本模块仅保留兼容导出并默认禁用 `localRoot` 读盘策略。
 */
export {
  MAXIMUM_IMAGE_BYTES,
  MAXIMUM_IMAGE_COUNT,
  MAXIMUM_REMOTE_REDIRECTS,
  MAXIMUM_TOTAL_IMAGE_BYTES,
  assertSafeSvgMarkup,
  createImageResolver,
  createSafeImageResolver,
  detectImageContentType,
  downloadRemoteImage,
  isPrivateIpAddress,
  isPrivateIpv4,
  isRemoteImageUrlAllowed,
  normalizeAssetPath,
  parseAndValidateDataImageUri,
  parseIpv6Groups,
  parseUploadedResources,
  stripIpHostFormatting,
  type ImageResolutionResult,
  type LoadedImage,
  type RemoteImageAllowlist,
  type RemoteImagePolicy,
  type SafeImageResolverOptions,
  type UploadedImageResource
} from "@tidaltolabs/markdown-document/node";
