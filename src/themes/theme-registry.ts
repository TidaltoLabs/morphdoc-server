/**
 * 15 套内置主题与外挂本地主题注册中心：
 * - 默认加载 `@tidaltolabs/markdown-theme-*` 全部 15 套官方主题及 `@tidaltolabs/markdown-theme-assets` 共享字体；
 * - 支持通过 `LOCAL_THEMES_DIR` / `THEMES_LOCAL_DIR` 挂载外部自定义主题（按 `theme.json` 校验并允许安全读取其目录内字体/图标资源）；
 * - 统一复用 `@tidaltolabs/markdown-font-pack` 加载并实时校验 `FONT_PACK_ROOT` 下的受校验字体包（WOFF2 + TrueType / SHA-256）；
 * - 支持按回环（`/renderer/assets/...`）与公开 API（`/api/v1/...` 或 `/api/...`）双前缀生成 CSS 资源引用。
 */
import { existsSync } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import {
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep
} from "node:path";
import type { ThemePageDefaults } from "@tidaltolabs/markdown-document/config";
import {
  MAXIMUM_DOCX_FONT_TOTAL_SOURCE_BYTES,
  docxThemeManifestSchema,
  type DocxFontFace,
  type DocxThemeManifest
} from "@tidaltolabs/markdown-docx/config";
import type { DocxFontSource } from "@tidaltolabs/markdown-docx/engine";
import {
  discoverFontPacks,
  findInstalledFontPackFace,
  readInstalledFontPackAsset,
  resolveFontPackFaces,
  type InstalledFontPack,
  type InstalledFontPackFace
} from "@tidaltolabs/markdown-font-pack";
import { resolveThemeLayers } from "@tidaltolabs/markdown-themes-engine";
import { readThemeCss } from "@tidaltolabs/markdown-themes-engine/node";

export type ThemeManifest = DocxThemeManifest;

const require = createRequire(import.meta.url);

export const BUILTIN_THEME_IDS = [
  "enterprise-red-simple",
  "formal-feasibility",
  "formal-regulation",
  "formal-report",
  "gov-red-letter",
  "gov-red-standard",
  "red-briefing",
  "slate",
  "tender-blind",
  "tender-business-blue",
  "tender-classic",
  "typora-github",
  "typora-like",
  "typora-pixyll",
  "typora-whitey"
] as const;

const EXTERNAL_THEME_PACKAGE_NAMES: Partial<
  Record<(typeof BUILTIN_THEME_IDS)[number], string>
> = {
  "typora-github": "github",
  "typora-pixyll": "pixyll",
  "typora-whitey": "whitey"
};

const ASSET_CONTENT_TYPES: Record<string, string> = {
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2"
};

const SHARED_THEME_ASSET_ID = "_shared";
const SHARED_FONT_CSS_PATH = "official-fonts/fonts.css";

export class UnsupportedThemeError extends Error {
  readonly statusCode = 400;
  constructor(themeId: string) {
    super(`不支持的报告主题：${themeId}`);
    this.name = "UnsupportedThemeError";
  }
}

export class ThemeAssetForbiddenError extends Error {
  readonly statusCode = 403;
  constructor(message = "主题资源路径越界或类型不被允许") {
    super(message);
    this.name = "ThemeAssetForbiddenError";
  }
}

export class ThemeAssetNotFoundError extends Error {
  readonly statusCode = 404;
  constructor(message = "未找到指定的主题资源") {
    super(message);
    this.name = "ThemeAssetNotFoundError";
  }
}

export interface ThemeSummary {
  id: string;
  name: string;
  version: string;
  description: string;
  category: ThemeManifest["category"];
  compatibleProfiles: string[];
  pageDefaults?: ThemePageDefaults | undefined;
  defaultCover: boolean;
  bundled: boolean;
  source: "bundled" | "local";
}

export interface ThemeRecord {
  manifest: ThemeManifest;
  directory: string;
  source: "bundled" | "local";
  defaultCover: boolean;
}

export interface ResolvedThemeBundle {
  summary: ThemeSummary;
  css: string;
}

export type ThemeCssAssetMode = "loopback" | "public";
export type PublicApiAssetPrefix = "/api/v1" | "/api";

export interface ResolveThemeBundleOptions {
  /** 资源链接模式：loopback（默认，内置渲染页面 `/renderer/assets/...`）或 public（对外 HTTP API） */
  assetMode?: ThemeCssAssetMode | undefined;
  /** 公开模式下使用的 API 路径前缀（仅允许 `"/api/v1"` 或 `"/api"`，默认 `"/api/v1"`） */
  apiPrefix?: PublicApiAssetPrefix | undefined;
}

export interface ThemeRegistryOptions {
  localThemesDir?: string | undefined;
  fontPackRoot?: string | undefined;
  defaultThemeId?: string | undefined;
  onWarning?: ((message: string) => void) | undefined;
}

interface MatchedFontPackFace {
  pack: InstalledFontPack;
  face: InstalledFontPackFace;
}

const ENGINE_CODE_FONT_FACES: readonly DocxFontFace[] = [
  {
    family: "MorphDoc Mono",
    aliases: [
      "Cascadia Mono",
      "Cascadia Code",
      "Consolas",
      "Lucida Console",
      "SFMono-Regular",
      "Menlo",
      "Monaco",
      "Courier New",
      "Courier",
      "Source Code Pro",
      "JetBrains Mono"
    ],
    source: "fonts/morphdoc-mono.ttf",
    weight: 400,
    style: "normal",
    license: "OFL-1.1"
  },
  {
    family: "MorphDoc Mono",
    aliases: [
      "Cascadia Mono",
      "Cascadia Code",
      "Consolas",
      "Lucida Console",
      "SFMono-Regular",
      "Menlo",
      "Monaco",
      "Courier New",
      "Courier",
      "Source Code Pro",
      "JetBrains Mono"
    ],
    source: "fonts/morphdoc-mono-bold.ttf",
    weight: 700,
    style: "normal",
    license: "OFL-1.1"
  }
];

function createFontPackCss(
  matches: ReadonlyMap<DocxFontFace, MatchedFontPackFace>,
  buildFontPackUrl: (matched: MatchedFontPackFace) => string
): string {
  if (matches.size === 0) {
    return "";
  }
  const fingerprints = new Set<string>();
  const rules: string[] = [];
  const emitted = new Set<string>();
  for (const [req, matched] of matches) {
    fingerprints.add(`${matched.pack.id}@${matched.pack.version}`);
    for (const target of matched.face.targets) {
      const key = `${target.toLocaleLowerCase("en-US")}:${req.weight}:${req.style}`;
      if (emitted.has(key)) continue;
      emitted.add(key);
      const url = buildFontPackUrl(matched);
      rules.push(
        [
          "@font-face {",
          `  font-family: "${target}";`,
          `  src: url("${url}") format("woff2");`,
          `  font-weight: ${req.weight};`,
          `  font-style: ${req.style};`,
          "  font-display: block;",
          "}"
        ].join("\n")
      );
    }
  }
  if (rules.length === 0) return "";
  return [`/* morphdoc-font-packs: ${[...fingerprints].join(", ")} */`, ...rules].join("\n");
}

const DEFAULT_COVER_THEME_IDS = new Set([
  "formal-feasibility",
  "formal-report",
  "tender-blind",
  "tender-business-blue",
  "tender-classic"
]);

const SHARED_COVER_POLISH_CSS = `
#write .doc-cover-project-report {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  break-after: page;
  break-inside: avoid;
}
#write .doc-cover-subtitle {
  margin: -6mm 0 12mm;
  font-size: 1.05em;
  line-height: 1.5;
  color: #475569;
  max-width: 82%;
}
#write .md-bs-callout-title {
  break-after: avoid;
  page-break-after: avoid;
}
`;

function isInsideDirectory(directory: string, target: string): boolean {
  const rel = relative(directory, target);
  return (
    rel === "" ||
    (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))
  );
}

async function resolveSafeFile(
  directory: string,
  relativePath: string
): Promise<string> {
  if (
    !relativePath ||
    isAbsolute(relativePath) ||
    relativePath.includes("\0") ||
    relativePath.split(/[\\/]/).includes("..")
  ) {
    throw new ThemeAssetForbiddenError("主题资源路径不安全");
  }
  const realDir = await realpath(directory);
  const candidate = resolve(realDir, relativePath);
  if (!isInsideDirectory(realDir, candidate)) {
    throw new ThemeAssetForbiddenError("主题资源路径越界");
  }
  let realCandidate: string;
  try {
    realCandidate = await realpath(candidate);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new ThemeAssetNotFoundError("主题资源不存在");
    }
    throw error;
  }
  if (!isInsideDirectory(realDir, realCandidate)) {
    throw new ThemeAssetForbiddenError("主题资源符号链接越界");
  }
  const fileStat = await stat(realCandidate);
  if (!fileStat.isFile()) {
    throw new ThemeAssetNotFoundError("主题资源不是有效文件");
  }
  return realCandidate;
}

function encodeAssetPath(path: string): string {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function createUrlBuilders(options: ResolveThemeBundleOptions = {}) {
  const mode = options.assetMode ?? "loopback";
  if (mode === "public") {
    const prefix: PublicApiAssetPrefix = options.apiPrefix === "/api" ? "/api" : "/api/v1";
    return {
      cacheKeyPrefix: `public:${prefix}`,
      assetUrl: (themeId: string, assetPath: string) =>
        `${prefix}/themes/${encodeURIComponent(themeId)}/assets/${encodeAssetPath(assetPath)}`,
      fontPackUrl: (matched: MatchedFontPackFace) =>
        `${prefix}/font-packs/${encodeURIComponent(matched.pack.id)}` +
        `/${encodeURIComponent(matched.pack.version)}` +
        `/${encodeURIComponent(matched.face.id)}/web?v=${encodeURIComponent(matched.face.web.sha256)}`
    };
  }
  return {
    cacheKeyPrefix: "loopback",
    assetUrl: (themeId: string, assetPath: string) =>
      themeId === SHARED_THEME_ASSET_ID
        ? `/renderer/assets/shared/${encodeAssetPath(assetPath)}`
        : `/renderer/assets/themes/${encodeURIComponent(themeId)}/${encodeAssetPath(assetPath)}`,
    fontPackUrl: (matched: MatchedFontPackFace) =>
      `/renderer/assets/font-packs/${encodeURIComponent(matched.pack.id)}` +
      `/${encodeURIComponent(matched.pack.version)}` +
      `/${encodeURIComponent(matched.face.id)}/web?v=${encodeURIComponent(matched.face.web.sha256)}`
  };
}

async function readThemeRecord(
  directory: string,
  id: string,
  source: "bundled" | "local"
): Promise<ThemeRecord> {
  const manifestPath = await resolveSafeFile(directory, "theme.json");
  const raw = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
  if (source === "local" && raw.bundled === undefined) {
    raw.bundled = false;
  }
  const manifest = docxThemeManifestSchema.parse(raw);
  if (manifest.id !== id) {
    throw new Error("主题目录名必须与主题 ID 一致");
  }
  await Promise.all(
    [manifest.base, manifest.entry, manifest.print]
      .filter((file): file is string => Boolean(file))
      .map((file) => resolveSafeFile(directory, file))
  );
  return {
    manifest,
    directory,
    source,
    defaultCover: DEFAULT_COVER_THEME_IDS.has(manifest.id)
  };
}

function toSummary(rec: ThemeRecord): ThemeSummary {
  return {
    id: rec.manifest.id,
    name: rec.manifest.name,
    version: rec.manifest.version,
    description: rec.manifest.description,
    category: rec.manifest.category,
    compatibleProfiles: [...rec.manifest.compatibleProfiles],
    ...(rec.manifest.pageDefaults ? { pageDefaults: rec.manifest.pageDefaults } : {}),
    defaultCover: rec.defaultCover,
    bundled: rec.manifest.bundled,
    source: rec.source
  };
}

export class ThemeRegistry {
  private readonly defaultThemeId: string;
  private readonly localThemesDir?: string | undefined;
  private readonly fontPackRoot?: string | undefined;
  private readonly onWarning?: ((message: string) => void) | undefined;
  private readonly sharedRoot: string;
  private recordsPromise?: Promise<ThemeRecord[]> | undefined;
  private fontPacksPromise?: Promise<InstalledFontPack[]> | undefined;
  private readonly sharedFontCssCache = new Map<string, Promise<string>>();
  private readonly cssCache = new Map<string, string>();

  constructor(options: ThemeRegistryOptions = {}) {
    this.defaultThemeId = options.defaultThemeId ?? "formal-feasibility";
    this.localThemesDir = options.localThemesDir;
    this.fontPackRoot = options.fontPackRoot;
    this.onWarning = options.onWarning;
    const sharedCss = require.resolve(
      `@tidaltolabs/markdown-theme-assets/${SHARED_FONT_CSS_PATH}`
    );
    this.sharedRoot = resolve(dirname(sharedCss), "..");
  }

  private async ensureFontPacks(): Promise<InstalledFontPack[]> {
    if (!this.fontPackRoot) {
      return [];
    }
    if (!this.fontPacksPromise) {
      this.fontPacksPromise = (async () => {
        const result = await discoverFontPacks({
          roots: [this.fontPackRoot!]
        });
        for (const diag of result.diagnostics) {
          if (diag.severity === "error" || diag.severity === "warning") {
            const target = diag.packId
              ? `${diag.packId}${diag.packVersion ? `@${diag.packVersion}` : ""}`
              : diag.root ?? "font-pack";
            this.onWarning?.(`已忽略字体包 ${target}（${diag.code}）：${diag.message}`);
          }
        }
        return result.packs;
      })().catch((error) => {
        this.fontPacksPromise = undefined;
        throw error;
      });
    }
    return this.fontPacksPromise;
  }

  private async matchFontPackFaces(
    faces: readonly DocxFontFace[]
  ): Promise<Map<DocxFontFace, MatchedFontPackFace>> {
    const matched = new Map<DocxFontFace, MatchedFontPackFace>();
    if (faces.length === 0 || !this.fontPackRoot) {
      return matched;
    }
    const packs = await this.ensureFontPacks();
    if (packs.length === 0) {
      return matched;
    }
    const resolution = resolveFontPackFaces(
      faces.map((face) => ({
        family: face.family,
        aliases: face.aliases,
        weight: face.weight,
        style: face.style
      })),
      packs
    );
    // resolveFontPackFaces 会根据 request 对象构建匹配；按索引或字段回填映射到原始 DocxFontFace
    for (const hit of resolution.resolved) {
      const sourceFace = faces.find(
        (candidate) =>
          !matched.has(candidate) &&
          candidate.family === hit.request.family &&
          candidate.weight === hit.request.weight &&
          candidate.style === hit.request.style
      );
      if (sourceFace) {
        matched.set(sourceFace, { pack: hit.pack, face: hit.face });
      }
    }
    return matched;
  }

  private async loadAllRecords(): Promise<ThemeRecord[]> {
    const bundled = await Promise.all(
      BUILTIN_THEME_IDS.map((id) => {
        const pkgName = EXTERNAL_THEME_PACKAGE_NAMES[id] ?? id;
        const dir = dirname(
          require.resolve(`@tidaltolabs/markdown-theme-${pkgName}/theme.json`)
        );
        return readThemeRecord(dir, id, "bundled");
      })
    );

    const local: ThemeRecord[] = [];
    if (this.localThemesDir && existsSync(this.localThemesDir)) {
      const entries = await readdir(this.localThemesDir, { withFileTypes: true });
      const bundledIds = new Set(bundled.map((r) => r.manifest.id));
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
        const dir = resolve(this.localThemesDir, entry.name);
        try {
          const rec = await readThemeRecord(dir, entry.name, "local");
          if (bundledIds.has(rec.manifest.id)) {
            this.onWarning?.(`已忽略与内置主题冲突的本地主题：${rec.manifest.id}`);
            continue;
          }
          local.push(rec);
        } catch (err) {
          this.onWarning?.(
            `已忽略无效本地主题 ${entry.name}：${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    }

    return [...bundled, ...local];
  }

  private async ensureRecords(): Promise<ThemeRecord[]> {
    if (!this.recordsPromise) {
      this.recordsPromise = this.loadAllRecords().catch((err) => {
        this.recordsPromise = undefined;
        throw err;
      });
    }
    return this.recordsPromise;
  }

  private async loadSharedFontCss(
    cacheKeyPrefix: string,
    assetUrl: (themeId: string, assetPath: string) => string
  ): Promise<string> {
    let pending = this.sharedFontCssCache.get(cacheKeyPrefix);
    if (!pending) {
      pending = resolveThemeLayers({
        manifest: {
          manifestVersion: 1,
          id: SHARED_THEME_ASSET_ID,
          entry: SHARED_FONT_CSS_PATH
        },
        readCss: (file) => readThemeCss(this.sharedRoot, file),
        assetUrl
      })
        .then(([css]) => css ?? "")
        .catch(() => "");
      this.sharedFontCssCache.set(cacheKeyPrefix, pending);
    }
    return pending;
  }

  invalidate(): void {
    this.recordsPromise = undefined;
    this.fontPacksPromise = undefined;
    this.sharedFontCssCache.clear();
    this.cssCache.clear();
  }

  async listThemes(): Promise<ThemeSummary[]> {
    const records = await this.ensureRecords();
    return records.map(toSummary);
  }

  async getThemeSummary(themeId?: string): Promise<ThemeSummary> {
    const id = (themeId ?? "").trim() || this.defaultThemeId;
    const records = await this.ensureRecords();
    const rec = records.find((item) => item.manifest.id === id);
    if (!rec) {
      throw new UnsupportedThemeError(id);
    }
    return toSummary(rec);
  }

  async resolveThemeBundle(
    themeId?: string,
    options: ResolveThemeBundleOptions = {}
  ): Promise<ResolvedThemeBundle> {
    const id = (themeId ?? "").trim() || this.defaultThemeId;
    const records = await this.ensureRecords();
    const rec = records.find((item) => item.manifest.id === id);
    if (!rec) {
      throw new UnsupportedThemeError(id);
    }

    const builders = createUrlBuilders(options);
    const cacheKey = `${builders.cacheKeyPrefix}:${id}`;
    let combinedCss = this.cssCache.get(cacheKey);
    if (!combinedCss) {
      const declaredFaces = rec.manifest.docxFonts?.faces ?? [];
      const [layers, fontPackMatches] = await Promise.all([
        resolveThemeLayers({
          manifest: rec.manifest,
          sharedAssets: rec.source === "bundled",
          readCss: (file) => readThemeCss(rec.directory, file),
          assetUrl: builders.assetUrl
        }),
        this.matchFontPackFaces([...declaredFaces, ...ENGINE_CODE_FONT_FACES])
      ]);
      if (rec.source === "bundled") {
        const sharedFontCss = await this.loadSharedFontCss(
          builders.cacheKeyPrefix,
          builders.assetUrl
        );
        if (sharedFontCss) {
          layers.unshift(sharedFontCss);
        }
      }
      const fontPackCss = createFontPackCss(fontPackMatches, builders.fontPackUrl);
      combinedCss = [SHARED_COVER_POLISH_CSS, ...layers, fontPackCss]
        .filter(Boolean)
        .join("\n");
      this.cssCache.set(cacheKey, combinedCss);
    }

    return {
      summary: toSummary(rec),
      css: combinedCss
    };
  }

  async getThemeRecord(themeId?: string): Promise<ThemeRecord> {
    const id = (themeId ?? "").trim() || this.defaultThemeId;
    const records = await this.ensureRecords();
    const rec = records.find((item) => item.manifest.id === id);
    if (!rec) {
      throw new UnsupportedThemeError(id);
    }
    return rec;
  }

  /** 读取主题 manifest 声明（或已挂载受校验字体包）的嵌入式 DOCX 字体资源 */
  async getDocxFonts(themeId?: string): Promise<DocxFontSource[]> {
    const rec = await this.getThemeRecord(themeId);
    const declaredFaces = rec.manifest.docxFonts?.faces ?? [];
    const candidateFaces = [...declaredFaces, ...ENGINE_CODE_FONT_FACES];
    const matches = await this.matchFontPackFaces(candidateFaces);
    const activeFaces = candidateFaces.filter(
      (face) => declaredFaces.includes(face) || matches.has(face)
    );
    if (activeFaces.length === 0) {
      return [];
    }
    const SHARED_SCHEME = "theme-shared:";
    const fonts = await Promise.all(
      activeFaces.map(async (face): Promise<DocxFontSource> => {
        const matched = matches.get(face);
        if (matched) {
          try {
            const bytes = await readInstalledFontPackAsset(matched.face.docx);
            return {
              ...face,
              aliases: [...new Set([...face.aliases, ...matched.face.targets])],
              source: `font-pack:${matched.pack.id}/${matched.pack.version}/${matched.face.id}/docx`,
              license: matched.pack.license,
              content: bytes
            };
          } catch {
            throw new ThemeAssetNotFoundError(
              `字体包 DOCX 资产缺失或校验失败：${matched.pack.id}@${matched.pack.version}/${matched.face.id}`
            );
          }
        }
        const isShared = face.source.startsWith(SHARED_SCHEME);
        if (isShared && rec.source !== "bundled") {
          throw new ThemeAssetForbiddenError("本地主题禁止引用内置共享字体资产");
        }
        const asset = await this.readAsset(
          isShared ? SHARED_THEME_ASSET_ID : rec.manifest.id,
          isShared ? face.source.slice(SHARED_SCHEME.length) : face.source
        );
        if (!asset || !asset.contentType.startsWith("font/")) {
          throw new ThemeAssetNotFoundError(`DOCX 字体资源无效或缺失：${face.source}`);
        }
        return {
          ...face,
          content: new Uint8Array(asset.content)
        };
      })
    );
    const totalBytes = fonts.reduce((sum, f) => sum + f.content.byteLength, 0);
    if (totalBytes > MAXIMUM_DOCX_FONT_TOTAL_SOURCE_BYTES) {
      throw new ThemeAssetForbiddenError("DOCX 嵌入式字体资源总大小超出限制");
    }
    return fonts;
  }

  /** 读取受校验字体包的 Web WOFF2 资源（供回环渲染页面或公开 API 使用） */
  async readFontPackWebAsset(
    packId: string,
    packVersion: string,
    faceId: string
  ): Promise<{ contentType: string; content: Buffer; sha256: string } | undefined> {
    if (!this.fontPackRoot) {
      return undefined;
    }
    const packs = await this.ensureFontPacks();
    const hit = findInstalledFontPackFace(packs, packId, packVersion, faceId);
    if (!hit) {
      return undefined;
    }
    try {
      const bytes = await readInstalledFontPackAsset(hit.face.web);
      return {
        contentType: "font/woff2",
        content: Buffer.from(bytes),
        sha256: hit.face.web.sha256
      };
    } catch (error) {
      this.onWarning?.(
        `读取字体包资产失败 ${packId}@${packVersion}/${faceId}：${error instanceof Error ? error.message : String(error)}`
      );
      return undefined;
    }
  }

  /** 安全读取内置共享资产（`themeId = "_shared"`）或具体主题目录内的静态字体/图片资产 */
  async readAsset(
    themeId: string,
    assetPath: string
  ): Promise<{ contentType: string; content: Buffer } | undefined> {
    if (
      !assetPath ||
      isAbsolute(assetPath) ||
      assetPath.includes("\0") ||
      assetPath.split(/[\\/]/).includes("..")
    ) {
      throw new ThemeAssetForbiddenError("主题资源路径不安全");
    }
    const extension = extname(assetPath).toLowerCase();
    const contentType = ASSET_CONTENT_TYPES[extension];
    if (!contentType) {
      throw new ThemeAssetForbiddenError("不支持的主题资源类型");
    }

    if (themeId === SHARED_THEME_ASSET_ID) {
      const target = await resolveSafeFile(this.sharedRoot, assetPath);
      return { contentType, content: await readFile(target) };
    }

    const records = await this.ensureRecords();
    const rec = records.find((item) => item.manifest.id === themeId);
    if (!rec) {
      return undefined;
    }
    const target = await resolveSafeFile(rec.directory, assetPath);
    return { contentType, content: await readFile(target) };
  }
}
