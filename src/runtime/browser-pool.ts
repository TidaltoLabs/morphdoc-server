/**
 * Playwright 无头 Chromium 实例池与请求级 BrowserContext 隔离封装：
 * - 单常驻浏览器进程，按请求新建独立隐身上下文并在 finally 中强制关闭；
 * - 注入 `--host-resolver-rules` 屏蔽外部 DNS 解析，并拦截全量 HTTP 与 WebSocket 流量；
 * - 支持可配置空闲回收、Linux `/dev/shm` 自适应降级及宿主机开发浏览器兜底。
 */
import { existsSync, statfsSync } from "node:fs";
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import type { ServiceConfig } from "../config.js";
import { inspectRendererRequestUrl } from "../security/ssrf-guard.js";

const MIN_DEV_SHM_BYTES = 128 * 1024 * 1024;

function shouldDisableDevShmUsage(): boolean {
  if (process.platform !== "linux") {
    return false;
  }
  try {
    const stats = statfsSync("/dev/shm");
    const availBytes = Number(stats.bavail) * Number(stats.bsize);
    return !Number.isFinite(availBytes) || availBytes < MIN_DEV_SHM_BYTES;
  } catch {
    return true;
  }
}

const DEV_BROWSER_CANDIDATES = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
];

export interface IsolatedContextOutcome<T> {
  result: T;
  blockedRequests: number;
}

export class BrowserPool {
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;
  private activeContexts = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly config: ServiceConfig) {}

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleRecycle(): void {
    this.clearIdleTimer();
    if (this.activeContexts > 0 || !this.browser) {
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.activeContexts === 0 && this.browser) {
        const stale = this.browser;
        this.browser = null;
        void stale.close().catch(() => undefined);
      }
    }, this.config.browserIdleRecycleMs);
    this.idleTimer.unref();
  }

  isReady(): boolean {
    return Boolean(this.browser && this.browser.isConnected());
  }

  async ensureStarted(): Promise<Browser> {
    this.clearIdleTimer();
    if (this.browser && this.browser.isConnected()) {
      return this.browser;
    }
    if (this.launching) {
      return this.launching;
    }

    this.launching = this.launchBrowser()
      .then((instance) => {
        this.browser = instance;
        instance.on("disconnected", () => {
          if (this.browser === instance) {
            this.browser = null;
          }
          this.clearIdleTimer();
        });
        return instance;
      })
      .finally(() => {
        this.launching = null;
      });

    return this.launching;
  }

  private async launchBrowser(): Promise<Browser> {
    const launchArgs = [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-gpu",
      "--font-render-hinting=none",
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost"
    ];
    if (shouldDisableDevShmUsage()) {
      launchArgs.push("--disable-dev-shm-usage");
    }

    const explicitPath = this.config.chromiumExecutablePath;
    if (explicitPath) {
      return chromium.launch({
        headless: true,
        executablePath: explicitPath,
        args: launchArgs
      });
    }

    try {
      return await chromium.launch({
        headless: true,
        args: launchArgs
      });
    } catch (primaryErr) {
      const fallback = DEV_BROWSER_CANDIDATES.find((candidate) =>
        existsSync(candidate)
      );
      if (fallback) {
        return chromium.launch({
          headless: true,
          executablePath: fallback,
          args: launchArgs
        });
      }
      throw primaryErr;
    }
  }

  async withIsolatedContext<T>(
    allowedOrigin: string,
    fn: (context: BrowserContext) => Promise<T>,
    signal?: AbortSignal,
    locale = "zh-CN"
  ): Promise<IsolatedContextOutcome<T>> {
    signal?.throwIfAborted();
    this.clearIdleTimer();
    this.activeContexts += 1;
    let context: BrowserContext | null = null;
    let abortListener: (() => void) | null = null;
    let blockedRequests = 0;

    try {
      const browser = await this.ensureStarted();
      signal?.throwIfAborted();

      context = await browser.newContext({
        viewport: { width: 1200, height: 1600 },
        deviceScaleFactor: 1,
        locale: locale || "zh-CN",
        serviceWorkers: "block",
        javaScriptEnabled: true,
        bypassCSP: false
      });

      if (signal) {
        const createdCtx = context;
        abortListener = () => {
          void createdCtx.close().catch(() => undefined);
        };
        if (signal.aborted) {
          abortListener();
          throw signal.reason ?? new DOMException("Render aborted", "AbortError");
        }
        signal.addEventListener("abort", abortListener, { once: true });
      }

      if (typeof context.routeWebSocket === "function") {
        await context.routeWebSocket("**/*", (ws) => {
          blockedRequests += 1;
          try {
            ws.close({ code: 1008, reason: "blockedbyclient" });
          } catch {
            // 忽略关闭竞争
          }
        });
      }

      await context.route("**/*", async (route) => {
        try {
          const decision = inspectRendererRequestUrl(
            route.request().url(),
            allowedOrigin
          );
          if (decision.allowed) {
            await route.continue();
            return;
          }
          if (!decision.silentAbort) {
            blockedRequests += 1;
          }
          await route.abort("blockedbyclient");
        } catch {
          // 上下文超时或取消关闭时 route 已销毁
        }
      });

      const result = await fn(context);
      return { result, blockedRequests };
    } finally {
      if (signal && abortListener) {
        signal.removeEventListener("abort", abortListener);
      }
      if (context) {
        await context.close().catch(() => undefined);
      }
      this.activeContexts = Math.max(0, this.activeContexts - 1);
      this.scheduleIdleRecycle();
    }
  }

  async close(): Promise<void> {
    this.clearIdleTimer();
    if (this.launching) {
      await this.launching.catch(() => null);
    }
    const current = this.browser;
    this.browser = null;
    if (current) {
      await current.close().catch(() => undefined);
    }
  }
}
