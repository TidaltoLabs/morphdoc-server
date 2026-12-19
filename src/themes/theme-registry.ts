/**
 * 15 套内置主题与外挂本地主题注册中心（薄委托层）：
 * - 核心加载、安全路径扫描、`font-pack` SHA-256 校验与 CSS 资源 URL 重写已内收至 `@tidaltolabs/markdown-document/node`；
 * - 本层仅保留 `morphdoc-server` 专属错误码映射（`UnsupportedThemeError` 400）、默认主题 `"formal-feasibility"`、
 *   共享字体目录定位与 `getDocxFonts()`（读取 DOCX 嵌入字体字节并执行总大小上限校验）。
 */
import { createRequire } from "node:module";
import { dirname, extname, resolve } from "node:path";
import type { ThemePageDefaults } from "@tidaltolabs/markdown-document/config";
import {
  DocumentThemeAssetForbiddenError,
  DocumentThemeAssetNotFoundError,
  UnsupportedDocumentThemeError,
  createDocumentThemeRegistry,
  type DocumentThemeRecord,
  type DocumentThemeRegistry,
  type PublicApiAssetPrefix,
  type ThemeCssAssetMode
} from "@tidaltolabs/markdown-document/node";
import {
  MAXIMUM_DOCX_FONT_TOTAL_SOURCE_BYTES,
  docxThemeManifestSchema,
  type DocxFontFace,
  type DocxThemeManifest
} from "@tidaltolabs/markdown-docx/config";
import type { DocxFontSource } from "@tidaltolabs/markdown-docx/engine";
import {
  readInstalledFontPackAsset,
  resolveFontPackFaces,
  type InstalledFontPack,
  type InstalledFontPackFace
} from "@tidaltolabs/markdown-font-pack";
import { BUILTIN_THEME_IDS } from "@tidaltolabs/markdown-themes";

export { BUILTIN_THEME_IDS };
export type ThemeManifest = DocxThemeManifest;
export type { PublicApiAssetPrefix, ThemeCssAssetMode };

const require = createRequire(import.meta.url);
const SHARED_THEME_ASSET_ID = "_shared";
const SHARED_FONT_CSS_PATH = "official-fonts/fonts.css";

/** 公开静态资源端点允许暴露的文件扩展名白名单（防止 theme.json / CSS 等非资产文件被读取） */
const ALLOWED_ASSET_EXTENSIONS = new Set([
  ".gif",
  ".jpeg",
  ".jpg",
  ".png",
  ".svg",
  ".ttf",
  ".webp",
  ".woff",
  ".woff2"
]);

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

function toThemeRecord(rec: DocumentThemeRecord): ThemeRecord {
  const manifest = docxThemeManifestSchema.parse(rec.manifest);
  return {
    manifest,
    directory: rec.directory,
    source: rec.source,
    defaultCover: rec.defaultCover
  };
}

/**
 * 封装 `@tidaltolabs/markdown-document/node` `DocumentThemeRegistry` 并补充 DOCX 字体提取能力。
 */
export class ThemeRegistry {
  private readonly defaultThemeId: string;
  private readonly inner: DocumentThemeRegistry;
  private readonly onWarning?: ((message: string) => void) | undefined;

  constructor(options: ThemeRegistryOptions = {}) {
    this.defaultThemeId = options.defaultThemeId ?? "formal-feasibility";
    this.onWarning = options.onWarning;
    const sharedCss = require.resolve(
      `@tidaltolabs/markdown-theme-assets/${SHARED_FONT_CSS_PATH}`
    );
    const sharedAssetsRoot = resolve(dirname(sharedCss), "..");
    this.inner = createDocumentThemeRegistry({
      defaultThemeId: this.defaultThemeId,
      localThemesDir: options.localThemesDir,
      allowLocalOverride: false,
      fontPackRoot: options.fontPackRoot,
      sharedAssetsRoot,
      extraCodeFontFaces: ENGINE_CODE_FONT_FACES,
      sharedPolishCss: SHARED_COVER_POLISH_CSS,
      onWarning: options.onWarning
    });
  }

  private mapError(err: unknown, themeId?: string): never {
    if (err instanceof UnsupportedDocumentThemeError) {
      throw new UnsupportedThemeError(themeId ?? err.message);
    }
    if (err instanceof DocumentThemeAssetForbiddenError) {
      throw new ThemeAssetForbiddenError(err.message);
    }
    if (err instanceof DocumentThemeAssetNotFoundError) {
      throw new ThemeAssetNotFoundError(err.message);
    }
    throw err;
  }

  async listThemes(): Promise<ThemeSummary[]> {
    return (await this.inner.listThemes()) as ThemeSummary[];
  }

  async getThemeSummary(themeId?: string): Promise<ThemeSummary> {
    const rec = await this.getThemeRecord(themeId);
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

  async resolveThemeBundle(
    themeId?: string,
    options: ResolveThemeBundleOptions = {}
  ): Promise<ResolvedThemeBundle> {
    const id = (themeId ?? "").trim() || this.defaultThemeId;
    try {
      const bundle = await this.inner.resolveThemeBundle(id, options);
      return {
        summary: bundle.summary as ThemeSummary,
        css: bundle.css
      };
    } catch (err) {
      this.mapError(err, id);
    }
  }

  async getThemeRecord(themeId?: string): Promise<ThemeRecord> {
    const id = (themeId ?? "").trim() || this.defaultThemeId;
    try {
      return toThemeRecord(await this.inner.getTheme(id));
    } catch (err) {
      this.mapError(err, id);
    }
  }

  /** 读取主题 manifest 声明（或已挂载受校验字体包）的嵌入式 DOCX 字体资源 */
  async getDocxFonts(themeId?: string): Promise<DocxFontSource[]> {
    const rec = await this.getThemeRecord(themeId);
    const declaredFaces = rec.manifest.docxFonts?.faces ?? [];
    const candidateFaces = [...declaredFaces, ...ENGINE_CODE_FONT_FACES];
    const packs = await this.inner.getInstalledFontPacks();
    const matches = new Map<DocxFontFace, MatchedFontPackFace>();

    if (packs.length > 0 && candidateFaces.length > 0) {
      const requests = candidateFaces.map((face) => ({
        family: face.family,
        aliases: face.aliases,
        weight: face.weight ?? 400,
        style: face.style ?? "normal"
      }));
      const resolution = resolveFontPackFaces(requests, packs);
      for (const hit of resolution.resolved) {
        const idx = requests.findIndex(
          (req) =>
            req.family === hit.request.family &&
            req.weight === hit.request.weight &&
            req.style === hit.request.style &&
            req.aliases === hit.request.aliases
        );
        const sourceFace = idx >= 0 ? candidateFaces[idx] : undefined;
        if (sourceFace && !matches.has(sourceFace)) {
          matches.set(sourceFace, { pack: hit.pack, face: hit.face });
        }
      }
    }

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
    try {
      const asset = await this.inner.readFontPackWebAsset(packId, packVersion, faceId);
      return {
        contentType: asset.contentType || "font/woff2",
        content: Buffer.from(asset.content),
        sha256: asset.sha256
      };
    } catch (err) {
      if (err instanceof DocumentThemeAssetNotFoundError) {
        return undefined;
      }
      this.onWarning?.(
        `读取字体包资产失败 ${packId}@${packVersion}/${faceId}：${err instanceof Error ? err.message : String(err)}`
      );
      return undefined;
    }
  }

  /** 安全读取内置共享资产（`themeId = "_shared"`）或具体主题目录内的静态字体/图片资产 */
  async readAsset(
    themeId: string,
    assetPath: string
  ): Promise<{ contentType: string; content: Buffer } | undefined> {
    const ext = extname(assetPath).toLowerCase();
    if (!assetPath || !ext || !ALLOWED_ASSET_EXTENSIONS.has(ext)) {
      if (assetPath.includes("..") || assetPath.includes("\0") || !ALLOWED_ASSET_EXTENSIONS.has(ext)) {
        throw new ThemeAssetForbiddenError("不支持的主题资源类型或路径不安全");
      }
    }
    try {
      const asset = await this.inner.readThemeStaticAsset(themeId, assetPath);
      return { contentType: asset.contentType, content: asset.content };
    } catch (err) {
      if (err instanceof UnsupportedDocumentThemeError) {
        return undefined;
      }
      if (err instanceof DocumentThemeAssetNotFoundError) {
        throw new ThemeAssetNotFoundError(err.message);
      }
      if (err instanceof DocumentThemeAssetForbiddenError) {
        throw new ThemeAssetForbiddenError(err.message);
      }
      if (err instanceof Error && /不是文件/u.test(err.message)) {
        throw new ThemeAssetNotFoundError(err.message);
      }
      throw err;
    }
  }
}
