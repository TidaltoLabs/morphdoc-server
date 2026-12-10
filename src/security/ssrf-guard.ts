/**
 * 强防 SSRF 请求拦截策略：
 * 在无头 Chromium 渲染期间，仅允许加载本机回环同源的 `/renderer/*` 静态资产与内联 `data:` / `blob:` / `about:blank`；
 * 一切外部公网地址、Kubernetes 内网 Service/IP、`file://`、`ws://` 均被直接阻断。
 */

export interface UrlGuardDecision {
  allowed: boolean;
  /** 浏览器例行无害占位请求（如 favicon），直接拦截但不计入异常外链审计计数 */
  silentAbort?: boolean;
  reason?: string;
}

/** 校验请求 IP 是否属于本机回环地址 */
export function isLoopbackAddress(ip: string | undefined): boolean {
  if (!ip) return false;
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

/** 校验无头 Chromium 渲染期间发出的子资源请求是否安全允许 */
export function inspectRendererRequestUrl(
  rawUrl: string,
  allowedOrigin: string
): UrlGuardDecision {
  const cleanUrl = (rawUrl || "").trim();
  if (!cleanUrl) {
    return { allowed: false, reason: "empty_url" };
  }

  let allowed: URL;
  try {
    allowed = new URL(allowedOrigin);
  } catch {
    return { allowed: false, reason: "invalid_allowed_origin" };
  }

  if (
    cleanUrl === "about:blank" ||
    cleanUrl.startsWith("data:") ||
    cleanUrl.startsWith(`blob:${allowed.origin}/`)
  ) {
    return { allowed: true };
  }

  let parsed: URL;
  try {
    parsed = new URL(cleanUrl);
  } catch {
    return { allowed: false, reason: "invalid_url" };
  }

  if (parsed.protocol !== allowed.protocol || parsed.host !== allowed.host) {
    return { allowed: false, reason: `disallowed_origin:${parsed.origin}` };
  }

  if (parsed.pathname === "/favicon.ico") {
    return { allowed: false, silentAbort: true, reason: "favicon" };
  }

  if (parsed.pathname === "/renderer" || parsed.pathname.startsWith("/renderer/")) {
    return { allowed: true };
  }

  return { allowed: false, reason: `disallowed_path:${parsed.pathname}` };
}
