/**
 * 受校验字体包只读加载器（零额外运行时依赖）：
 * - 按 `<fontPackRoot>/<packId>/<version>/font-pack.json` 目录结构发现已安装字体包；
 * - 强制校验目录与文件非符号链接、路径未越界、字节长度与 SHA-256 指纹一致；
 * - 按 `family` / `aliases` 与 `weight` / `style` 精确匹配字体包的 `targets`，
 *   分别为浏览器渲染提供 WOFF2 `@font-face` 与为 DOCX 嵌入提供 TTF 资源。
 */
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { DocxFontFace } from "@tidaltolabs/markdown-docx/config";

export interface FontPackAssetRef {
  path: string;
  format: string;
  bytes: number;
  sha256: string;
}

export interface LoadedFontPackFace {
  id: string;
  targets: string[];
  weight: number;
  style: "normal" | "italic";
  web: FontPackAssetRef;
  docx: FontPackAssetRef;
}

export interface LoadedFontPack {
  id: string;
  version: string;
  license: string;
  directory: string;
  faces: LoadedFontPackFace[];
}

export interface MatchedFontPackFace {
  pack: LoadedFontPack;
  face: LoadedFontPackFace;
}

function sha256Hex(content: Uint8Array | string): string {
  return createHash("sha256").update(content).digest("hex").toLowerCase();
}

function isContainedPath(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function compareSemverDesc(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .split("-", 1)[0]!
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a, "en");
}

function isSafeAssetRef(raw: unknown): raw is FontPackAssetRef {
  if (!raw || typeof raw !== "object") return false;
  const candidate = raw as Record<string, unknown>;
  return (
    typeof candidate.path === "string" &&
    candidate.path.length > 0 &&
    !isAbsolute(candidate.path) &&
    !candidate.path.includes("\0") &&
    !candidate.path.split(/[\\/]/u).includes("..") &&
    typeof candidate.format === "string" &&
    Number.isInteger(candidate.bytes) &&
    (candidate.bytes as number) > 0 &&
    typeof candidate.sha256 === "string" &&
    /^[a-f0-9]{64}$/iu.test(candidate.sha256)
  );
}

async function readVerifiedAsset(
  packDir: string,
  asset: FontPackAssetRef
): Promise<Buffer> {
  const candidate = resolve(packDir, ...asset.path.split(/[\\/]/u));
  if (!isContainedPath(packDir, candidate)) {
    throw new Error(`字体包资源路径越界：${asset.path}`);
  }
  const linkInfo = await lstat(candidate);
  if (linkInfo.isSymbolicLink() || !linkInfo.isFile()) {
    throw new Error(`字体包资源不是普通文件：${asset.path}`);
  }
  const realCandidate = await realpath(candidate);
  if (!isContainedPath(packDir, realCandidate)) {
    throw new Error(`字体包资源符号链接越界：${asset.path}`);
  }
  const fileInfo = await stat(realCandidate);
  if (fileInfo.size !== asset.bytes) {
    throw new Error(`字体包资源字节长度不匹配：${asset.path}`);
  }
  const content = await readFile(realCandidate);
  if (sha256Hex(content) !== asset.sha256.toLowerCase()) {
    throw new Error(`字体包资源 SHA-256 不匹配：${asset.path}`);
  }
  return content;
}

async function loadSingleFontPack(
  root: string,
  expectedId: string,
  expectedVersion: string,
  versionDir: string
): Promise<LoadedFontPack> {
  const packDir = await realpath(versionDir);
  if (!isContainedPath(root, packDir)) {
    throw new Error(`字体包目录越界：${expectedId}@${expectedVersion}`);
  }
  const manifestPath = resolve(packDir, "font-pack.json");
  const manifestStat = await lstat(manifestPath);
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    throw new Error("font-pack.json 不是普通文件");
  }
  const raw = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
  if (
    raw.manifestVersion !== 1 ||
    raw.id !== expectedId ||
    raw.version !== expectedVersion ||
    typeof raw.license !== "string" ||
    !Array.isArray(raw.faces)
  ) {
    throw new Error(`font-pack.json 结构或标识不匹配：${expectedId}@${expectedVersion}`);
  }

  // 校验许可证文件完整性（若清单声明了 licenseFile 与哈希）
  if (
    typeof raw.licenseFile === "string" &&
    typeof raw.licenseSha256 === "string" &&
    Number.isInteger(raw.licenseBytes)
  ) {
    await readVerifiedAsset(packDir, {
      path: raw.licenseFile,
      format: "text",
      bytes: raw.licenseBytes as number,
      sha256: raw.licenseSha256
    });
  }

  const faces: LoadedFontPackFace[] = [];
  for (const item of raw.faces) {
    if (!item || typeof item !== "object") {
      throw new Error("字体包 face 定义无效");
    }
    const f = item as Record<string, unknown>;
    if (
      typeof f.id !== "string" ||
      !Array.isArray(f.targets) ||
      f.targets.length === 0 ||
      !f.targets.every((t) => typeof t === "string" && t.trim().length > 0) ||
      !Number.isInteger(f.weight) ||
      (f.style !== "normal" && f.style !== "italic") ||
      !isSafeAssetRef(f.web) ||
      !isSafeAssetRef(f.docx)
    ) {
      throw new Error(`字体包 face 元数据不完整：${String(f.id ?? "")}`);
    }
    // 启动加载时校验两个资产文件的字节数与 SHA-256，防止篡改资产进入运行时
    await readVerifiedAsset(packDir, f.web);
    await readVerifiedAsset(packDir, f.docx);
    faces.push({
      id: f.id,
      targets: f.targets.map((t) => (t as string).trim()),
      weight: f.weight as number,
      style: f.style,
      web: { ...f.web, sha256: f.web.sha256.toLowerCase() },
      docx: { ...f.docx, sha256: f.docx.sha256.toLowerCase() }
    });
  }

  return {
    id: expectedId,
    version: expectedVersion,
    license: raw.license,
    directory: packDir,
    faces
  };
}

export class FontPackLoader {
  private packsPromise?: Promise<LoadedFontPack[]> | undefined;

  constructor(
    private readonly rootDir?: string | undefined,
    private readonly onWarning?: ((message: string) => void) | undefined
  ) {}

  invalidate(): void {
    this.packsPromise = undefined;
  }

  async listPacks(): Promise<LoadedFontPack[]> {
    if (!this.rootDir) {
      return [];
    }
    if (!this.packsPromise) {
      this.packsPromise = this.scanPacks(this.rootDir).catch((error) => {
        this.packsPromise = undefined;
        throw error;
      });
    }
    return this.packsPromise;
  }

  private async scanPacks(configuredRoot: string): Promise<LoadedFontPack[]> {
    const requestedRoot = resolve(configuredRoot);
    let realRoot: string;
    try {
      const reqStat = await lstat(requestedRoot);
      if (reqStat.isSymbolicLink() || !reqStat.isDirectory()) {
        this.onWarning?.(`字体包根目录不是普通目录：${requestedRoot}`);
        return [];
      }
      realRoot = await realpath(requestedRoot);
    } catch {
      return [];
    }

    const candidates: LoadedFontPack[] = [];
    const idEntries = (await readdir(realRoot, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name, "en")
    );
    for (const idEntry of idEntries) {
      if (!idEntry.isDirectory() || idEntry.isSymbolicLink()) continue;
      const idDir = resolve(realRoot, idEntry.name);
      const versionEntries = (await readdir(idDir, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name, "en")
      );
      for (const versionEntry of versionEntries) {
        if (!versionEntry.isDirectory() || versionEntry.isSymbolicLink()) continue;
        try {
          candidates.push(
            await loadSingleFontPack(
              realRoot,
              idEntry.name,
              versionEntry.name,
              resolve(idDir, versionEntry.name)
            )
          );
        } catch (error) {
          this.onWarning?.(
            `已跳过无效字体包 ${idEntry.name}@${versionEntry.name}：${error instanceof Error ? error.message : String(error)}`
          );
        }
      }
    }

    // 每个字体包 ID 仅保留版本号最高且校验通过的一个实例
    const selected = new Map<string, LoadedFontPack>();
    for (const candidate of candidates.sort((a, b) => {
      const idDiff = a.id.localeCompare(b.id, "en");
      return idDiff !== 0 ? idDiff : compareSemverDesc(a.version, b.version);
    })) {
      if (!selected.has(candidate.id)) {
        selected.set(candidate.id, candidate);
      }
    }
    return [...selected.values()];
  }

  /** 将主题/内置字面声明匹配到已加载的受校验字体包字面 */
  async resolveFaces(
    requests: readonly DocxFontFace[]
  ): Promise<Map<DocxFontFace, MatchedFontPackFace>> {
    const packs = await this.listPacks();
    const matches = new Map<DocxFontFace, MatchedFontPackFace>();
    if (packs.length === 0 || requests.length === 0) {
      return matches;
    }
    for (const req of requests) {
      const names = new Set(
        [req.family, ...req.aliases].map((name) => name.trim().toLocaleLowerCase("en-US"))
      );
      let matched: MatchedFontPackFace | undefined;
      for (const pack of packs) {
        for (const face of pack.faces) {
          if (face.weight !== req.weight || face.style !== req.style) continue;
          const hits = face.targets.some((t) => names.has(t.toLocaleLowerCase("en-US")));
          if (hits) {
            matched = { pack, face };
            break;
          }
        }
        if (matched) break;
      }
      if (matched) {
        matches.set(req, matched);
      }
    }
    return matches;
  }

  /** 读取已校验字体包的 Web(WOFF2) 或 DOCX(TTF) 字节 */
  async readAsset(
    packId: string,
    packVersion: string,
    faceId: string,
    kind: "web" | "docx"
  ): Promise<{ contentType: string; content: Buffer; sha256: string } | undefined> {
    const packs = await this.listPacks();
    const pack = packs.find((item) => item.id === packId && item.version === packVersion);
    const face = pack?.faces.find((item) => item.id === faceId);
    if (!pack || !face) {
      return undefined;
    }
    const asset = face[kind];
    return {
      contentType: kind === "web" ? "font/woff2" : "font/ttf",
      content: await readVerifiedAsset(pack.directory, asset),
      sha256: asset.sha256
    };
  }
}
