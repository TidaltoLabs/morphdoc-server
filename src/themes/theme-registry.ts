/**
 * 15 套内置主题与外挂本地主题注册中心：
 * - 默认加载 `@tidaltolabs/markdown-theme-*` 全部 15 套官方主题及 `@tidaltolabs/markdown-theme-assets` 共享字体；
 * - 支持通过 `LOCAL_THEMES_DIR` 挂载外部自定义主题（按 `theme.json` 校验并允许安全读取其目录内字体/图标资源）；
 * - 将所有 CSS 内的相对资源与 `theme-shared:` 引用统一重写为受本机回环守卫保护的 `/renderer/assets/...` 路径。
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
  type DocxThemeManifest
} from "@tidaltolabs/markdown-docx/config";
import type { DocxFontSource } from "@tidaltolabs/markdown-docx/engine";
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

export interface ThemeRegistryOptions {
  localThemesDir?: string | undefined;
  defaultThemeId?: string | undefined;
  onWarning?: ((message: string) => void) | undefined;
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

function createLoopbackAssetUrl(themeId: string, assetPath: string): string {
  if (themeId === SHARED_THEME_ASSET_ID) {
    return `/renderer/assets/shared/${encodeAssetPath(assetPath)}`;
  }
  return `/renderer/assets/themes/${encodeURIComponent(themeId)}/${encodeAssetPath(assetPath)}`;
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
    source: rec.source
  };
}

export class ThemeRegistry {
  private readonly defaultThemeId: string;
  private readonly localThemesDir?: string | undefined;
  private readonly onWarning?: ((message: string) => void) | undefined;
  private readonly sharedRoot: string;
  private recordsPromise?: Promise<ThemeRecord[]> | undefined;
  private sharedFontCssPromise?: Promise<string> | undefined;
  private readonly cssCache = new Map<string, string>();

  constructor(options: ThemeRegistryOptions = {}) {
    this.defaultThemeId = options.defaultThemeId ?? "formal-feasibility";
    this.localThemesDir = options.localThemesDir;
    this.onWarning = options.onWarning;
    const sharedCss = require.resolve(
      `@tidaltolabs/markdown-theme-assets/${SHARED_FONT_CSS_PATH}`
    );
    this.sharedRoot = resolve(dirname(sharedCss), "..");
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

  private async loadSharedFontCss(): Promise<string> {
    if (!this.sharedFontCssPromise) {
      this.sharedFontCssPromise = resolveThemeLayers({
        manifest: {
          manifestVersion: 1,
          id: SHARED_THEME_ASSET_ID,
          entry: SHARED_FONT_CSS_PATH
        },
        readCss: (file) => readThemeCss(this.sharedRoot, file),
        assetUrl: createLoopbackAssetUrl
      })
        .then(([css]) => css ?? "")
        .catch(() => "");
    }
    return this.sharedFontCssPromise;
  }

  invalidate(): void {
    this.recordsPromise = undefined;
    this.sharedFontCssPromise = undefined;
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

  async resolveThemeBundle(themeId?: string): Promise<ResolvedThemeBundle> {
    const id = (themeId ?? "").trim() || this.defaultThemeId;
    const records = await this.ensureRecords();
    const rec = records.find((item) => item.manifest.id === id);
    if (!rec) {
      throw new UnsupportedThemeError(id);
    }

    let combinedCss = this.cssCache.get(id);
    if (!combinedCss) {
      const layers = await resolveThemeLayers({
        manifest: rec.manifest,
        sharedAssets: rec.source === "bundled",
        readCss: (file) => readThemeCss(rec.directory, file),
        assetUrl: createLoopbackAssetUrl
      });
      if (rec.source === "bundled") {
        const sharedFontCss = await this.loadSharedFontCss();
        if (sharedFontCss) {
          layers.unshift(sharedFontCss);
        }
      }
      combinedCss = [SHARED_COVER_POLISH_CSS, ...layers]
        .filter(Boolean)
        .join("\n");
      this.cssCache.set(id, combinedCss);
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

  /** 读取主题 manifest 声明的嵌入式 DOCX 字体资源（仅限字体扩展名且限制总字节数） */
  async getDocxFonts(themeId?: string): Promise<DocxFontSource[]> {
    const rec = await this.getThemeRecord(themeId);
    const faces = rec.manifest.docxFonts?.faces ?? [];
    if (faces.length === 0) {
      return [];
    }
    const SHARED_SCHEME = "theme-shared:";
    const fonts = await Promise.all(
      faces.map(async (face) => {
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
