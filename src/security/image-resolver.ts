/**
 * 受控图片资源解析与防 SSRF 预抓取模块：
 * - 支持内联 `data:image/*` 与请求附带的 base64 `resources[]` 图片素材（含路径穿越、体积与魔数校验）；
 * - 远程 `http(s)` 图片默认关闭；按需开启后严格执行 `REMOTE_IMAGE_ALLOWLIST`（`*` 或 URL 前缀校验）、
 *   私网 IP/DNS 重绑定阻断、重定向限制与 SVG 恶意脚本/外链清洗；
 * - 所有通过校验的图片均转为 `data:` URL 注入 Markdown，确保无头 Chromium 自身永远断网运行。
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { extractMarkdownImageSources } from "@tidaltolabs/markdown-document/renderer";
import type { RemoteImageAllowlist } from "../config.js";

export const MAXIMUM_IMAGE_COUNT = 50;
export const MAXIMUM_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAXIMUM_TOTAL_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAXIMUM_REMOTE_REDIRECTS = 3;

const failedImageDataUrl = `data:image/svg+xml;base64,${Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="120" viewBox="0 0 640 120"><rect width="640" height="120" fill="#f8fafc"/><rect x="1" y="1" width="638" height="118" fill="none" stroke="#cbd5e1"/><text x="320" y="67" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#64748b">图片未加载或超出访问策略</text></svg>'
).toString("base64")}`;

export interface UploadedImageResource {
  path: string;
  contentType?: string | undefined;
  data: string;
}

export interface LoadedImage {
  content: Buffer;
  contentType: string;
}

export interface RemoteImagePolicy {
  enabled: boolean;
  allowlist: RemoteImageAllowlist;
  allowPrivateIp: boolean;
  timeoutMs: number;
}

export interface ImageResolutionResult {
  sources: ReadonlyMap<string, string>;
  warnings: string[];
}

export interface ImageResolverOptions {
  policy: RemoteImagePolicy;
  remoteLoader?: ((url: string, policy: RemoteImagePolicy) => Promise<LoadedImage>) | undefined;
  dnsLookup?: typeof lookup | undefined;
}

/** 判断 IPv4 地址是否属于私网、回环、保留或链路本地段 */
export function isPrivateIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  const [first, second] = parts;
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255) ||
    first === undefined ||
    second === undefined
  ) {
    return true;
  }
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 198 && (second === 18 || second === 19)) ||
    first >= 224
  );
}

/** 判断 IPv4 / IPv6 地址是否属于非公网地址 */
export function isPrivateIpAddress(address: string): boolean {
  const normalized = address.toLowerCase();
  if (isIP(normalized) === 4) {
    return isPrivateIpv4(normalized);
  }
  if (isIP(normalized) !== 6) {
    return true;
  }
  if (
    normalized === "::" ||
    normalized === "::1" ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd") ||
    /^fe[89ab]/u.test(normalized)
  ) {
    return true;
  }
  const mapped = normalized.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/u)?.[1];
  return mapped ? isPrivateIpv4(mapped) : false;
}

/**
 * 依据 `REMOTE_IMAGE_ENABLED` 与 `REMOTE_IMAGE_ALLOWLIST` 校验远程 URL 是否被策略放行。
 * 对前缀白名单采用 URL 解析级比对（强制 `origin` 完全相等，并在路径边界校验前缀），防止主机后缀绕过。
 */
export function isRemoteImageUrlAllowed(
  rawUrl: string,
  policy: Pick<RemoteImagePolicy, "enabled" | "allowlist">
): boolean {
  if (!policy.enabled) {
    return false;
  }

  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return false;
  }

  if (target.protocol !== "http:" && target.protocol !== "https:") {
    return false;
  }
  if (target.username || target.password) {
    return false;
  }

  if (policy.allowlist === "*") {
    return true;
  }
  if (policy.allowlist.length === 0) {
    return false;
  }

  for (const rawPrefix of policy.allowlist) {
    let prefix: URL;
    try {
      prefix = new URL(rawPrefix);
    } catch {
      continue;
    }

    if (target.origin !== prefix.origin) {
      continue;
    }

    const prefixPath = prefix.pathname;
    if (prefixPath === "/" && !rawPrefix.slice(prefix.origin.length).startsWith("/")) {
      return true;
    }
    if (prefixPath.endsWith("/")) {
      if (target.pathname.startsWith(prefixPath)) {
        return true;
      }
      continue;
    }
    if (
      target.pathname === prefixPath ||
      target.pathname.startsWith(`${prefixPath}/`)
    ) {
      return true;
    }
  }

  return false;
}

/** 校验图片二进制魔数并清洗 SVG 脚本与外部引用 */
export function detectImageContentType(content: Buffer): string {
  if (
    content.length >= 8 &&
    content.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    )
  ) {
    return "image/png";
  }
  if (
    content.length >= 3 &&
    content[0] === 0xff &&
    content[1] === 0xd8 &&
    content[2] === 0xff
  ) {
    return "image/jpeg";
  }
  const prefix = content.subarray(0, 12).toString("ascii");
  if (prefix.startsWith("GIF87a") || prefix.startsWith("GIF89a")) {
    return "image/gif";
  }
  if (prefix.startsWith("RIFF") && prefix.endsWith("WEBP")) {
    return "image/webp";
  }
  if (
    content.length >= 12 &&
    content.subarray(4, 12).toString("ascii").startsWith("ftyp") &&
    /(?:avif|avis)/u.test(content.subarray(8, 32).toString("ascii"))
  ) {
    return "image/avif";
  }
  const textPrefix = content
    .subarray(0, Math.min(content.length, 4096))
    .toString("utf8")
    .replace(/^\uFEFF/u, "")
    .trimStart();
  if (/^(?:<\?xml[\s\S]*?\?>\s*)?<svg[\s>]/iu.test(textPrefix)) {
    const svg = content.toString("utf8");
    if (
      /<script\b|<foreignObject\b|\son\w+\s*=|(?:href|src)\s*=\s*["'](?:https?:|\/\/)/iu.test(
        svg
      )
    ) {
      throw new Error("SVG 包含不安全的脚本或外部资源引用");
    }
    return "image/svg+xml";
  }
  throw new Error("资源不是受支持的图片格式");
}

/** 规范化并安全校验上传素材路径（禁止绝对路径与 `..` 穿越） */
export function normalizeAssetPath(source: string): string {
  const pathOnly = source.split(/[?#]/u, 1)[0] ?? "";
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathOnly);
  } catch {
    throw new Error("图片路径 URL 编码无效");
  }
  const normalized = decoded.replace(/\\/gu, "/");
  if (
    normalized.startsWith("/") ||
    /^[a-z]:\//iu.test(normalized) ||
    normalized.includes("\0")
  ) {
    throw new Error("不允许绝对图片路径");
  }
  const segments = normalized
    .split("/")
    .filter((segment) => segment && segment !== ".");
  if (segments.length === 0 || segments.includes("..")) {
    throw new Error("图片路径为空或越过工作目录");
  }
  return segments.join("/");
}

async function assertAllowedRemoteTarget(
  url: URL,
  policy: RemoteImagePolicy,
  dnsLookup: typeof lookup
): Promise<void> {
  if (!isRemoteImageUrlAllowed(url.href, policy)) {
    throw new Error("远程图片未开启或不在允许白名单内");
  }
  if (policy.allowPrivateIp) {
    return;
  }
  const hostname = url.hostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new Error("禁止抓取本地回环地址图片");
  }
  if (isIP(hostname)) {
    if (isPrivateIpAddress(hostname)) {
      throw new Error("图片地址指向非公网 IP");
    }
    return;
  }
  const addresses = await dnsLookup(hostname, { all: true, verbatim: true });
  if (
    addresses.length === 0 ||
    addresses.some(({ address }) => isPrivateIpAddress(address))
  ) {
    throw new Error("图片域名解析到非公网 IP");
  }
}

async function readResponseBody(response: Response): Promise<Buffer> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAXIMUM_IMAGE_BYTES) {
    throw new Error("远程图片超过单文件大小限制");
  }
  if (!response.body) {
    throw new Error("远程图片响应体为空");
  }
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAXIMUM_IMAGE_BYTES) {
      await reader.cancel();
      throw new Error("远程图片超过单文件大小限制");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

/** 服务端安全抓取远程图片（校验证书/重定向/白名单/私网/体积/魔数） */
export async function downloadRemoteImage(
  source: string,
  policy: RemoteImagePolicy,
  fetcher: typeof fetch = fetch,
  dnsLookup: typeof lookup = lookup
): Promise<LoadedImage> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), policy.timeoutMs);
  try {
    let current = new URL(source);
    for (
      let redirectCount = 0;
      redirectCount <= MAXIMUM_REMOTE_REDIRECTS;
      redirectCount += 1
    ) {
      await assertAllowedRemoteTarget(current, policy, dnsLookup);
      const response = await fetcher(current, {
        redirect: "manual",
        signal: controller.signal,
        headers: {
          accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml",
          "user-agent": "morphdoc-server/0.1"
        }
      });
      if (
        response.status >= 300 &&
        response.status < 400 &&
        response.headers.has("location")
      ) {
        if (redirectCount === MAXIMUM_REMOTE_REDIRECTS) {
          throw new Error("远程图片重定向次数过多");
        }
        current = new URL(response.headers.get("location")!, current);
        continue;
      }
      if (!response.ok) {
        throw new Error(`远程图片返回 HTTP ${response.status}`);
      }
      const content = await readResponseBody(response);
      return {
        content,
        contentType: detectImageContentType(content)
      };
    }
    throw new Error("远程图片重定向次数过多");
  } finally {
    clearTimeout(timer);
  }
}

/** 解析并校验请求附带的 base64 图片素材列表 */
export function parseUploadedResources(value: unknown): Map<string, LoadedImage> {
  if (value === undefined) {
    return new Map<string, LoadedImage>();
  }
  if (!Array.isArray(value)) {
    throw new Error("图片素材 resources 必须是数组");
  }
  if (value.length > MAXIMUM_IMAGE_COUNT) {
    throw new Error(`图片素材数量不能超过 ${MAXIMUM_IMAGE_COUNT}`);
  }
  const result = new Map<string, LoadedImage>();
  let totalBytes = 0;
  for (const item of value) {
    if (
      typeof item !== "object" ||
      item === null ||
      !("path" in item) ||
      !("data" in item) ||
      typeof item.path !== "string" ||
      typeof item.data !== "string" ||
      item.data.length > Math.ceil((MAXIMUM_IMAGE_BYTES * 4) / 3) + 16
    ) {
      throw new Error("图片素材参数格式无效");
    }
    const normalized = normalizeAssetPath(item.path);
    if (result.has(normalized)) {
      throw new Error(`图片素材路径重复：${normalized}`);
    }
    const base64Payload = item.data.replace(/^data:[^;]+;base64,/iu, "");
    const content = Buffer.from(base64Payload, "base64");
    if (content.length === 0 || content.length > MAXIMUM_IMAGE_BYTES) {
      throw new Error(`图片素材大小超限或为空：${normalized}`);
    }
    totalBytes += content.length;
    if (totalBytes > MAXIMUM_TOTAL_IMAGE_BYTES) {
      throw new Error("图片素材总大小超过限制");
    }
    result.set(normalized, {
      content,
      contentType: detectImageContentType(content)
    });
  }
  return result;
}

function imageToDataUrl(image: LoadedImage): string {
  return `data:${image.contentType};base64,${image.content.toString("base64")}`;
}

/** 创建受控图片解析器（含请求内素材匹配与按需远程抓取缓存） */
export function createImageResolver(options: ImageResolverOptions) {
  const dnsLookup = options.dnsLookup ?? lookup;
  const remoteLoader =
    options.remoteLoader ??
    ((url: string, policy: RemoteImagePolicy) =>
      downloadRemoteImage(url, policy, fetch, dnsLookup));

  const remoteCache = new Map<
    string,
    { expiresAt: number; promise: Promise<LoadedImage> }
  >();

  function loadRemoteCached(url: string): Promise<LoadedImage> {
    const cached = remoteCache.get(url);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.promise;
    }
    const promise = remoteLoader(url, options.policy);
    remoteCache.set(url, {
      expiresAt: Date.now() + 5 * 60_000,
      promise
    });
    if (remoteCache.size > 100) {
      const oldest = remoteCache.keys().next().value;
      if (oldest) {
        remoteCache.delete(oldest);
      }
    }
    void promise.catch(() => {
      if (remoteCache.get(url)?.promise === promise) {
        remoteCache.delete(url);
      }
    });
    return promise;
  }

  return async function resolveImages(
    markdown: string,
    resources: unknown
  ): Promise<ImageResolutionResult> {
    const references = extractMarkdownImageSources(markdown);
    if (references.length > MAXIMUM_IMAGE_COUNT) {
      throw new Error(`图片引用数量不能超过 ${MAXIMUM_IMAGE_COUNT}`);
    }
    const uploaded = parseUploadedResources(resources);
    const sources = new Map<string, string>();
    const warnings: string[] = [];
    let resolvedBytes = 0;

    for (const source of references) {
      if (source.startsWith("data:")) {
        continue;
      }
      try {
        let image: LoadedImage;
        if (/^https?:\/\//iu.test(source)) {
          if (!isRemoteImageUrlAllowed(source, options.policy)) {
            throw new Error(
              options.policy.enabled
                ? "远程图片地址不在允许白名单内"
                : "服务端已禁用远程图片抓取"
            );
          }
          image = await loadRemoteCached(source);
        } else {
          const normalized = normalizeAssetPath(source);
          const uploadedImage = uploaded.get(normalized);
          if (!uploadedImage) {
            throw new Error("未上传对应的图片素材且服务端禁止读取本地磁盘路径");
          }
          image = uploadedImage;
        }

        resolvedBytes += image.content.length;
        if (resolvedBytes > MAXIMUM_TOTAL_IMAGE_BYTES) {
          throw new Error("文档内联图片总大小超过限制");
        }
        sources.set(source, imageToDataUrl(image));
      } catch (error) {
        const message = error instanceof Error ? error.message : "未知错误";
        warnings.push(`图片 ${source} 加载失败：${message}`);
        sources.set(source, failedImageDataUrl);
      }
    }

    return { sources, warnings };
  };
}
