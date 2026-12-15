import { describe, expect, it } from "vitest";
import { loadConfig, parseRemoteImageAllowlist } from "../src/config.js";
import {
  ConcurrencyGate,
  QueueFullError
} from "../src/runtime/concurrency-gate.js";
import {
  extractApiKeyFromHeaders,
  isAuthExemptPath,
  shouldWarnUnauthenticatedExpose,
  verifyApiKey
} from "../src/security/auth.js";
import {
  createImageResolver,
  detectImageContentType,
  downloadRemoteImage,
  isPrivateIpAddress,
  isPrivateIpv4,
  isRemoteImageUrlAllowed,
  normalizeAssetPath,
  parseAndValidateDataImageUri,
  parseUploadedResources
} from "../src/security/image-resolver.js";
import { OutputFormatRegistry, UnsupportedFormatError } from "../src/formats/output-format.js";
import {
  inspectRendererRequestUrl,
  isLoopbackAddress
} from "../src/security/ssrf-guard.js";

describe("config 环境变量解析", () => {
  it("提供安全默认值并支持全参数边界限制", () => {
    const def = loadConfig({});
    expect(def.host).toBe("127.0.0.1");
    expect(def.port).toBe(3000);
    expect(def.apiKeys).toEqual([]);
    expect(def.remoteImageEnabled).toBe(false);
    expect(def.remoteImageAllowlist).toEqual([]);
    expect(def.jobStoreDriver).toBe("memory");
    expect(def.artifactStoreDriver).toBe("local-temp");
    expect(def.defaultAssetFormat).toBe("png");
    expect(def.defaultAssetScale).toBe(2);
    expect(def.defaultAssetPadding).toBe(16);
    expect(def.defaultAssetQuality).toBe(92);
    expect(def.defaultMermaidTheme).toBe("aurora-glass");
    expect(def.defaultEchartsTheme).toBe("document");
    expect(def.assetMaxEdgePx).toBe(8192);
    expect(def.assetMaxTotalPixels).toBe(33_554_432);
    expect(def.assetMaxOutputBytes).toBe(20 * 1024 * 1024);
    expect(def.maxAssetSourceBytes).toBe(512 * 1024);

    const custom = loadConfig({
      HOST: "0.0.0.0",
      PORT: "8080",
      API_KEY: "k1",
      API_KEYS: '["k1", "k2"]',
      AUTH_EXEMPT_HEALTH: "false",
      CORS_ORIGINS: "https://app.example.com,https://admin.example.com",
      PDF_CONCURRENCY: "99",
      PDF_MAX_QUEUE: "-3",
      PDF_TIMEOUT_MS: "1000",
      MAX_MARKDOWN_BYTES: "2048",
      REMOTE_IMAGE_ENABLED: "yes",
      REMOTE_IMAGE_ALLOWLIST: '["https://cdn.example.com/img/"]',
      REMOTE_IMAGE_ALLOW_PRIVATE_IP: "true",
      JOB_TTL_MS: "30000",
      JOB_MAX_RECORDS: "50",
      DEFAULT_ASSET_FORMAT: "WEBP",
      DEFAULT_ASSET_SCALE: "3.5",
      DEFAULT_ASSET_PADDING: "24",
      DEFAULT_ASSET_QUALITY: "120",
      DEFAULT_MERMAID_THEME: "midnight-glass",
      DEFAULT_ECHARTS_THEME: "dark",
      ASSET_MAX_EDGE_PX: "4096",
      ASSET_MAX_TOTAL_PIXELS: "16777216",
      ASSET_MAX_OUTPUT_BYTES: "10485760",
      MAX_ASSET_SOURCE_BYTES: "262144"
    });
    expect(custom.host).toBe("0.0.0.0");
    expect(custom.apiKeys).toEqual(["k1", "k2"]);
    expect(custom.authExemptHealth).toBe(false);
    expect(custom.corsOrigins).toEqual([
      "https://app.example.com",
      "https://admin.example.com"
    ]);
    expect(custom.pdfConcurrency).toBe(8);
    expect(custom.pdfMaxQueue).toBe(0);
    expect(custom.pdfTimeoutMs).toBe(5_000);
    expect(custom.remoteImageEnabled).toBe(true);
    expect(custom.remoteImageAllowlist).toEqual(["https://cdn.example.com/img/"]);
    expect(custom.remoteImageAllowPrivateIp).toBe(true);
    expect(custom.defaultAssetFormat).toBe("webp");
    expect(custom.defaultAssetScale).toBe(3.5);
    expect(custom.defaultAssetPadding).toBe(24);
    expect(custom.defaultAssetQuality).toBe(100);
    expect(custom.defaultMermaidTheme).toBe("midnight-glass");
    expect(custom.defaultEchartsTheme).toBe("dark");
    expect(custom.assetMaxEdgePx).toBe(4096);
    expect(custom.assetMaxTotalPixels).toBe(16_777_216);
    expect(custom.assetMaxOutputBytes).toBe(10_485_760);
    expect(custom.maxAssetSourceBytes).toBe(262_144);

    const invalidAssetCfg = loadConfig({
      DEFAULT_ASSET_FORMAT: "bmp",
      DEFAULT_ASSET_SCALE: "not-a-num"
    });
    expect(invalidAssetCfg.defaultAssetFormat).toBe("png");
    expect(invalidAssetCfg.defaultAssetScale).toBe(2);

    expect(parseRemoteImageAllowlist("*")).toBe("*");
    expect(parseRemoteImageAllowlist("https://a.com,*")).toBe("*");
    expect(parseRemoteImageAllowlist("https://a.com, https://b.com")).toEqual([
      "https://a.com",
      "https://b.com"
    ]);
  });
});

describe("security/auth 类 vLLM 轻量鉴权", () => {
  it("支持 Bearer 与 X-API-Key 常量时间比对与探针豁免", () => {
    expect(extractApiKeyFromHeaders({ authorization: "Bearer secret-1" })).toBe("secret-1");
    expect(extractApiKeyFromHeaders({ "x-api-key": "secret-2" })).toBe("secret-2");
    expect(extractApiKeyFromHeaders({})).toBeUndefined();

    expect(verifyApiKey(undefined, [])).toBe(true);
    expect(verifyApiKey(undefined, ["k1"])).toBe(false);
    expect(verifyApiKey("wrong", ["k1", "k2"])).toBe(false);
    expect(verifyApiKey("k2", ["k1", "k2"])).toBe(true);

    expect(isAuthExemptPath("/renderer/index.html", false)).toBe(true);
    expect(isAuthExemptPath("/health/ready", true)).toBe(true);
    expect(isAuthExemptPath("/health/ready", false)).toBe(false);
    expect(isAuthExemptPath("/api/v1/render/pdf", true)).toBe(false);

    expect(shouldWarnUnauthenticatedExpose({ host: "127.0.0.1", apiKeys: [] })).toBe(false);
    expect(shouldWarnUnauthenticatedExpose({ host: "0.0.0.0", apiKeys: [] })).toBe(true);
    expect(shouldWarnUnauthenticatedExpose({ host: "0.0.0.0", apiKeys: ["k1"] })).toBe(false);
  });
});

describe("security/ssrf-guard 回环渲染守卫", () => {
  it("严格校验回环 IP 与允许的资源 URL", () => {
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("10.0.0.1")).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);

    const origin = "http://127.0.0.1:3000";
    expect(inspectRendererRequestUrl("about:blank", origin).allowed).toBe(true);
    expect(inspectRendererRequestUrl("data:image/png;base64,AA", origin).allowed).toBe(true);
    expect(inspectRendererRequestUrl(`blob:${origin}/abc`, origin).allowed).toBe(true);
    expect(inspectRendererRequestUrl(`${origin}/renderer/index.html`, origin).allowed).toBe(true);
    expect(inspectRendererRequestUrl(`${origin}/renderer/katex/katex.min.css`, origin).allowed).toBe(true);

    expect(inspectRendererRequestUrl("", origin).allowed).toBe(false);
    expect(inspectRendererRequestUrl("not a url", origin).allowed).toBe(false);
    expect(inspectRendererRequestUrl("https://evil.example.com/a.js", origin).allowed).toBe(false);
    expect(inspectRendererRequestUrl(`${origin}/api/v1/themes`, origin).allowed).toBe(false);

    const favicon = inspectRendererRequestUrl(`${origin}/favicon.ico`, origin);
    expect(favicon.allowed).toBe(false);
    expect(favicon.silentAbort).toBe(true);
  });
});

describe("security/image-resolver 白名单与防 SSRF 图片解析", () => {
  it("阻断私网 IP 与主机前缀绕过，支持 * 与精确前缀匹配", () => {
    expect(isPrivateIpv4("127.0.0.1")).toBe(true);
    expect(isPrivateIpv4("10.20.1.5")).toBe(true);
    expect(isPrivateIpv4("172.16.0.1")).toBe(true);
    expect(isPrivateIpv4("192.168.1.1")).toBe(true);
    expect(isPrivateIpv4("169.254.169.254")).toBe(true);
    expect(isPrivateIpv4("8.8.8.8")).toBe(false);
    expect(isPrivateIpAddress("::1")).toBe(true);
    expect(isPrivateIpAddress("[::1]")).toBe(true);
    expect(isPrivateIpAddress("[fe80::1%eth0]")).toBe(true);
    expect(isPrivateIpAddress("fd12:3456::1")).toBe(true);
    expect(isPrivateIpAddress("::ffff:192.168.1.1")).toBe(true);
    expect(isPrivateIpAddress("::ffff:7f00:1")).toBe(true);
    expect(isPrivateIpAddress("[0:0:0:0:0:ffff:7f00:1]")).toBe(true);
    expect(isPrivateIpAddress("64:ff9b::10.0.0.1")).toBe(true);
    expect(isPrivateIpAddress("2606:4700:4700::1111")).toBe(false);
    expect(isPrivateIpAddress("[2606:4700:4700::1111]")).toBe(false);

    expect(
      isRemoteImageUrlAllowed("https://cdn.example.com/a.png", {
        enabled: false,
        allowlist: "*"
      })
    ).toBe(false);

    expect(
      isRemoteImageUrlAllowed("https://cdn.example.com/a.png", {
        enabled: true,
        allowlist: "*"
      })
    ).toBe(true);

    const prefixPolicy = {
      enabled: true,
      allowlist: [
        "https://cdn.example.com/public",
        "https://assets.example.org"
      ]
    };
    expect(isRemoteImageUrlAllowed("https://cdn.example.com/public/a.png", prefixPolicy)).toBe(true);
    expect(isRemoteImageUrlAllowed("https://cdn.example.com/public2/a.png", prefixPolicy)).toBe(false);
    expect(isRemoteImageUrlAllowed("https://cdn.example.com/private/a.png", prefixPolicy)).toBe(false);
    expect(isRemoteImageUrlAllowed("https://assets.example.org.evil.com/a.png", prefixPolicy)).toBe(false);
    expect(isRemoteImageUrlAllowed("https://assets.example.org/logo.png", prefixPolicy)).toBe(true);
  });

  it("识别 PNG/JPEG/GIF/WEBP/SVG 魔数并拦截不安全 SVG 与非法路径", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    expect(detectImageContentType(png)).toBe("image/png");
    expect(detectImageContentType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(detectImageContentType(Buffer.from("GIF89a......"))).toBe("image/gif");
    expect(detectImageContentType(Buffer.from("RIFF1234WEBP"))).toBe("image/webp");
    expect(detectImageContentType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe("image/svg+xml");
    expect(() => detectImageContentType(Buffer.from("<svg><script>alert(1)</script></svg>"))).toThrow();
    expect(() => detectImageContentType(Buffer.from('<svg><a xlink:href="https://evil.com"/></svg>'))).toThrow();
    expect(() => detectImageContentType(Buffer.from("plain text"))).toThrow();

    expect(() => parseAndValidateDataImageUri("data:text/html,<script>alert(1)</script>")).toThrow();
    expect(() => parseAndValidateDataImageUri("data:image/png;base64,PHN2Zz48L3N2Zz4=")).toThrow();
    const okDataImg = parseAndValidateDataImageUri(`data:image/png;base64,${png.toString("base64")}`);
    expect(okDataImg.contentType).toBe("image/png");

    expect(normalizeAssetPath("./sub/pic.png?v=1")).toBe("sub/pic.png");
    expect(() => normalizeAssetPath("../secret.png")).toThrow();
    expect(() => normalizeAssetPath("/etc/passwd")).toThrow();
    expect(() => normalizeAssetPath("C:\\a.png")).toThrow();

    const parsed = parseUploadedResources([
      { path: "charts/demo.png", data: png.toString("base64") }
    ]);
    expect(parsed.get("charts/demo.png")?.contentType).toBe("image/png");
    expect(() => parseUploadedResources("bad")).toThrow();
  });

  it("支持基于 mock fetcher 与 DNS 的远程图片抓取、私网拦截与降级告警", async () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
    const publicDns = (async () => [{ address: "93.184.216.34", family: 4 }]) as never;
    const privateDns = (async () => [{ address: "10.0.0.8", family: 4 }]) as never;

    const okImg = await downloadRemoteImage(
      "https://cdn.example.com/a.png",
      {
        enabled: true,
        allowlist: ["https://cdn.example.com/"],
        allowPrivateIp: false,
        timeoutMs: 5000
      },
      async () =>
        new Response(pngBytes, {
          status: 200,
          headers: { "content-length": String(pngBytes.length) }
        }),
      publicDns
    );
    expect(okImg.contentType).toBe("image/png");

    await expect(
      downloadRemoteImage(
        "https://rebind.example.com/a.png",
        {
          enabled: true,
          allowlist: "*",
          allowPrivateIp: false,
          timeoutMs: 5000
        },
        async () => new Response(pngBytes, { status: 200 }),
        privateDns
      )
    ).rejects.toThrow(/非公网/);

    await expect(
      downloadRemoteImage(
        "http://[::ffff:7f00:1]/secret.png",
        {
          enabled: true,
          allowlist: "*",
          allowPrivateIp: false,
          timeoutMs: 5000
        },
        async () => new Response(pngBytes, { status: 200 }),
        publicDns
      )
    ).rejects.toThrow(/非公网/);

    const abortCtrl = new AbortController();
    abortCtrl.abort(new Error("外层请求已取消"));
    await expect(
      downloadRemoteImage(
        "https://cdn.example.com/a.png",
        {
          enabled: true,
          allowlist: "*",
          allowPrivateIp: false,
          timeoutMs: 5000
        },
        async () => new Response(pngBytes, { status: 200 }),
        publicDns,
        abortCtrl.signal
      )
    ).rejects.toThrow(/外层请求已取消/);

    const resolver = createImageResolver({
      policy: {
        enabled: true,
        allowlist: ["https://cdn.example.com/"],
        allowPrivateIp: false,
        timeoutMs: 5000
      },
      remoteLoader: async () => ({ content: pngBytes, contentType: "image/png" })
    });
    const safeDataUri = `data:image/png;base64,${pngBytes.toString("base64")}`;
    // markdown-it 默认允许 png/jpeg/gif/webp data URI，测试伪造 MIME 内嵌 SVG 脚本被安全拦截
    const spoofedMimeSvgUri = `data:image/png;base64,${Buffer.from("<svg><foreignObject><script>alert(1)</script></foreignObject></svg>").toString("base64")}`;
    expect(() =>
      parseAndValidateDataImageUri(
        `data:image/svg+xml;base64,${Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64")}`
      )
    ).toThrow();
    const res = await resolver(
      `![ok](https://cdn.example.com/a.png)\n![blocked](https://other.com/b.png)\n![local](./up.png)\n![good-data](${safeDataUri})\n![bad-svg](${spoofedMimeSvgUri})`,
      [{ path: "./up.png", data: pngBytes.toString("base64") }]
    );
    expect(res.sources.get("https://cdn.example.com/a.png")).toMatch(/^data:image\/png;base64,/);
    expect(res.sources.get("./up.png")).toMatch(/^data:image\/png;base64,/);
    expect(res.sources.get(safeDataUri)).toMatch(/^data:image\/png;base64,/);
    expect(res.warnings).toHaveLength(2);
    expect(res.sources.get("https://other.com/b.png")).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(res.sources.get(spoofedMimeSvgUri)).toMatch(/^data:image\/svg\+xml;base64,/);

    const fmtReg = new OutputFormatRegistry();
    expect(() => fmtReg.get("docx")).toThrow(UnsupportedFormatError);
  });
});

describe("runtime/concurrency-gate 并发排队与取消", () => {
  it("限制并发数、报告队列位次、满队列抛 429 且支持取消回收", async () => {
    const gate = new ConcurrencyGate(1, 1);
    const release1 = await gate.acquire();
    expect(gate.getStats()).toEqual({
      active: 1,
      queued: 0,
      maxConcurrent: 1,
      maxQueue: 1
    });

    const ac = new AbortController();
    let queuedWaiterId = "";
    const p2 = gate.acquire(ac.signal, (id, pos) => {
      queuedWaiterId = id;
      expect(pos).toBe(1);
    });
    expect(gate.getQueuePosition(queuedWaiterId)).toBe(1);

    await expect(gate.acquire()).rejects.toBeInstanceOf(QueueFullError);

    ac.abort(new Error("用户主动取消"));
    await expect(p2).rejects.toThrow(/用户主动取消/);
    expect(gate.getQueuePosition(queuedWaiterId)).toBeUndefined();

    release1();
    expect(gate.getStats().active).toBe(0);
  });
});
