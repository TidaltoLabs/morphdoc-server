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
  remoteLoader?:
    | ((url: string, policy: RemoteImagePolicy, signal?: AbortSignal) => Promise<LoadedImage>)
    | undefined;
  dnsLookup?: typeof lookup | undefined;
}

const ALLOWED_INLINE_DATA_IMAGE_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/svg+xml"
]);

/** 去除 URL 主机名中的 IPv6 方括号与可选 Zone ID（如 `[::1]`、`[fe80::1%eth0]`） */
function stripIpHostFormatting(host: string): string {
  const trimmed = host.trim();
  const unbracketed =
    trimmed.startsWith("[") && trimmed.endsWith("]")
      ? trimmed.slice(1, -1)
      : trimmed;
  const zoneIndex = unbracketed.indexOf("%");
  return zoneIndex >= 0 ? unbracketed.slice(0, zoneIndex) : unbracketed;
}

/** 解析 IPv6 地址为 8 个 16-bit 整数分组（支持 `::` 压缩与内嵌 IPv4 尾段） */
function parseIpv6Groups(address: string): number[] | null {
  const clean = stripIpHostFormatting(address).toLowerCase();
  if (!clean || isIP(clean) !== 6) {
    return null;
  }

  let working = clean;
  const lastColon = working.lastIndexOf(":");
  if (lastColon !== -1 && working.slice(lastColon + 1).includes(".")) {
    const ipv4Tail = working.slice(lastColon + 1);
    const octets = ipv4Tail.split(".").map(Number);
    if (
      octets.length !== 4 ||
      octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
    ) {
      return null;
    }
    const gHigh = (((octets[0] ?? 0) << 8) | (octets[1] ?? 0)).toString(16);
    const gLow = (((octets[2] ?? 0) << 8) | (octets[3] ?? 0)).toString(16);
    working = `${working.slice(0, lastColon)}:${gHigh}:${gLow}`;
  }

  const parts = working.split("::");
  if (parts.length > 2) {
    return null;
  }

  const head = parts[0] ? parts[0].split(":").filter((s) => s.length > 0) : [];
  const tail = parts[1] ? parts[1].split(":").filter((s) => s.length > 0) : [];
  const totalProvided = head.length + tail.length;
  if (
    (parts.length === 1 && totalProvided !== 8) ||
    (parts.length === 2 && totalProvided > 8)
  ) {
    return null;
  }

  const missing = parts.length === 2 ? 8 - totalProvided : 0;
  const hexGroups = [...head, ...Array<string>(missing).fill("0"), ...tail];
  if (hexGroups.length !== 8) {
    return null;
  }

  const groups: number[] = [];
  for (const hex of hexGroups) {
    if (!/^[0-9a-f]{1,4}$/u.test(hex)) {
      return null;
    }
    groups.push(Number.parseInt(hex, 16));
  }
  return groups;
}

/** 严格审查 SVG 文本是否包含脚本、嵌入式文档或外部资源拉取 */
function assertSafeSvgMarkup(svg: string): void {
  const unsafePattern =
    /<script\b|<foreignObject\b|<iframe\b|<object\b|<embed\b|<applet\b|<meta\b|<base\b|\son\w+\s*=|(?:xlink:)?href\s*=\s*(?:["']?\s*(?:javascript:|vbscript:|data:text\/html|https?:|\/\/))|\bsrc\s*=\s*(?:["']?\s*(?:javascript:|vbscript:|https?:|\/\/))|@import\b|url\(\s*["']?\s*(?:https?:|\/\/|javascript:|vbscript:)|expression\s*\(/iu;
  if (unsafePattern.test(svg)) {
    throw new Error("SVG 包含不安全的脚本、交互事件或外部资源引用");
  }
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

/** 判断 IPv4 / IPv6 地址是否属于非公网地址（含方括号与 IPv4-mapped IPv6 各种编码形式） */
export function isPrivateIpAddress(address: string): boolean {
  const normalized = stripIpHostFormatting(address).toLowerCase();
  if (isIP(normalized) === 4) {
    return isPrivateIpv4(normalized);
  }
  const groups = parseIpv6Groups(normalized);
  if (!groups) {
    return true;
  }

  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;

  // 未指定地址 :: 与本地回环 ::1
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) {
    return true;
  }
  // Unique Local (fc00::/7)、Link-Local (fe80::/10)、Multicast (ff00::/8)
  if ((g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80 || (g0 & 0xff00) === 0xff00) {
    return true;
  }
  // Discard-Only (0100::/64)、Teredo (2001:0000::/32)、Documentation (2001:db8::/32)
  if (
    (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) ||
    (g0 === 0x2001 && (g1 === 0x0000 || g1 === 0x0db8))
  ) {
    return true;
  }

  const ipv4FromTail = `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
  // IPv4-mapped (::ffff:0:0/96) 与 IPv4-compatible (::/96)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) {
    return isPrivateIpv4(ipv4FromTail);
  }
  // NAT64 (64:ff9b::/96)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isPrivateIpv4(ipv4FromTail);
  }
  // 6to4 (2002::/16)
  if (g0 === 0x2002) {
    const ipv4From6to4 = `${(g1 >> 8) & 0xff}.${g1 & 0xff}.${(g2 >> 8) & 0xff}.${g2 & 0xff}`;
    return isPrivateIpv4(ipv4From6to4);
  }

  return false;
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
    assertSafeSvgMarkup(svg);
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
  const hostname = stripIpHostFormatting(url.hostname).toLowerCase();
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

/** 服务端安全抓取远程图片（校验证书/重定向/白名单/私网/体积/魔数，支持外部 AbortSignal） */
export async function downloadRemoteImage(
  source: string,
  policy: RemoteImagePolicy,
  fetcher: typeof fetch = fetch,
  dnsLookup: typeof lookup = lookup,
  outerSignal?: AbortSignal
): Promise<LoadedImage> {
  outerSignal?.throwIfAborted();
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`远程图片请求超时（超过 ${policy.timeoutMs} ms）`)),
    policy.timeoutMs
  );
  const signal = outerSignal
    ? AbortSignal.any([outerSignal, controller.signal])
    : controller.signal;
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
        signal,
        headers: {
          accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml",
          "user-agent": "morphdoc-server/0.3.0"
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

/** 解析并安全校验内联 `data:image/*` URI（MIME 白名单、解码体积、魔数与 SVG 脚本过滤） */
export function parseAndValidateDataImageUri(dataUri: string): LoadedImage {
  const match = dataUri.match(/^data:([^;,]+)((?:;[^;,]*)*),(.*)$/is);
  if (!match) {
    throw new Error("内联 data URI 格式无效");
  }
  const declaredMime = (match[1] ?? "").trim().toLowerCase();
  if (!ALLOWED_INLINE_DATA_IMAGE_MIME.has(declaredMime)) {
    throw new Error(`不支持的内联 data URI MIME 类型：${declaredMime || "未知"}`);
  }

  const params = (match[2] ?? "").toLowerCase();
  const rawPayload = match[3] ?? "";
  const isBase64 = /(?:^|;)base64(?:$|;)/u.test(params);
  const maxEncodedChars = isBase64
    ? Math.ceil((MAXIMUM_IMAGE_BYTES * 4) / 3) + 16
    : MAXIMUM_IMAGE_BYTES * 3;
  if (rawPayload.length === 0 || rawPayload.length > maxEncodedChars) {
    throw new Error("内联图片体积超限或为空");
  }

  let content: Buffer;
  if (isBase64) {
    content = Buffer.from(rawPayload.replace(/\s+/gu, ""), "base64");
  } else {
    let decodedText: string;
    try {
      decodedText = decodeURIComponent(rawPayload);
    } catch {
      throw new Error("内联图片 URL 编码无效");
    }
    content = Buffer.from(decodedText, "utf8");
  }

  if (content.length === 0 || content.length > MAXIMUM_IMAGE_BYTES) {
    throw new Error("内联图片解码体积超限或为空");
  }

  const detectedType = detectImageContentType(content);
  if (detectedType !== declaredMime) {
    throw new Error(`内联图片实际内容类型（${detectedType}）与声明（${declaredMime}）不匹配`);
  }

  return { content, contentType: detectedType };
}

/** 创建受控图片解析器（含请求内素材匹配与按需远程抓取缓存） */
export function createImageResolver(options: ImageResolverOptions) {
  const dnsLookup = options.dnsLookup ?? lookup;
  const remoteLoader =
    options.remoteLoader ??
    ((url: string, policy: RemoteImagePolicy, signal?: AbortSignal) =>
      downloadRemoteImage(url, policy, fetch, dnsLookup, signal));

  const remoteCache = new Map<
    string,
    { expiresAt: number; promise: Promise<LoadedImage> }
  >();

  function loadRemoteCached(url: string, signal?: AbortSignal): Promise<LoadedImage> {
    if (signal) {
      // 有外部请求取消信号时直接透传，避免把单次请求取消污染共享缓存 Promise
      return remoteLoader(url, options.policy, signal);
    }
    const cached = remoteCache.get(url);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.promise;
    }
    const promise = remoteLoader(url, options.policy, undefined);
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
    resources: unknown,
    signal?: AbortSignal
  ): Promise<ImageResolutionResult> {
    signal?.throwIfAborted();
    const references = extractMarkdownImageSources(markdown);
    if (references.length > MAXIMUM_IMAGE_COUNT) {
      throw new Error(`图片引用数量不能超过 ${MAXIMUM_IMAGE_COUNT}`);
    }
    const uploaded = parseUploadedResources(resources);
    const sources = new Map<string, string>();
    const warnings: string[] = [];
    let resolvedBytes = 0;

    for (const source of references) {
      signal?.throwIfAborted();
      try {
        let image: LoadedImage;
        if (source.startsWith("data:")) {
          image = parseAndValidateDataImageUri(source);
        } else if (/^https?:\/\//iu.test(source)) {
          if (!isRemoteImageUrlAllowed(source, options.policy)) {
            throw new Error(
              options.policy.enabled
                ? "远程图片地址不在允许白名单内"
                : "服务端已禁用远程图片抓取"
            );
          }
          image = await loadRemoteCached(source, signal);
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
        if (signal?.aborted) {
          throw error;
        }
        const message = error instanceof Error ? error.message : "未知错误";
        warnings.push(`图片 ${source.slice(0, 80)} 加载失败：${message}`);
        sources.set(source, failedImageDataUrl);
      }
    }

    return { sources, warnings };
  };
}
