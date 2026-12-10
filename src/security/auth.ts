/**
 * 类 vLLM 轻量 API Key 鉴权与网络暴露告警工具：
 * - 未配置 `API_KEY` / `API_KEYS` 时保持零配置免鉴权（适合内网或本机调试）；
 * - 一旦配置密钥，要求所有非豁免路由通过 `Authorization: Bearer <key>` 或 `X-API-Key: <key>` 认证；
 * - 使用常量时间比较（`crypto.timingSafeEqual`）防范时序侧信道攻击。
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { ServiceConfig } from "../config.js";

function hashToken(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** 从请求头中提取客户端传入的 API Key（优先 Authorization Bearer，其次 X-API-Key） */
export function extractApiKeyFromHeaders(
  headers: Record<string, string | string[] | undefined>
): string | undefined {
  const rawAuth = headers.authorization;
  const authHeader = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
  if (typeof authHeader === "string") {
    const match = authHeader.trim().match(/^Bearer\s+(.+)$/iu);
    if (match?.[1]) {
      return match[1].trim();
    }
  }

  const rawApiKey = headers["x-api-key"];
  const apiKeyHeader = Array.isArray(rawApiKey) ? rawApiKey[0] : rawApiKey;
  if (typeof apiKeyHeader === "string" && apiKeyHeader.trim()) {
    return apiKeyHeader.trim();
  }

  return undefined;
}

/** 使用 SHA-256 + timingSafeEqual 执行常量时间密钥匹配 */
export function verifyApiKey(
  candidate: string | undefined,
  configuredKeys: readonly string[]
): boolean {
  if (configuredKeys.length === 0) {
    return true;
  }
  if (!candidate) {
    return false;
  }
  const candidateDigest = hashToken(candidate);
  let matched = false;
  for (const key of configuredKeys) {
    const keyDigest = hashToken(key);
    if (timingSafeEqual(candidateDigest, keyDigest)) {
      matched = true;
    }
  }
  return matched;
}

/** 判断路由是否属于探针或内部回环豁免路径 */
export function isAuthExemptPath(
  pathname: string,
  authExemptHealth: boolean
): boolean {
  if (pathname === "/renderer" || pathname.startsWith("/renderer/")) {
    return true;
  }
  if (
    authExemptHealth &&
    (pathname === "/health" ||
      pathname === "/health/live" ||
      pathname === "/health/ready")
  ) {
    return true;
  }
  return false;
}

/** 检查当前监听地址是否在未配置 API Key 时暴露于非回环接口 */
export function shouldWarnUnauthenticatedExpose(
  config: Pick<ServiceConfig, "host" | "apiKeys">
): boolean {
  if (config.apiKeys.length > 0) {
    return false;
  }
  const host = config.host.trim().toLowerCase();
  return host !== "127.0.0.1" && host !== "localhost" && host !== "::1";
}
