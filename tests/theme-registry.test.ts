import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BUILTIN_THEME_IDS,
  ThemeAssetForbiddenError,
  ThemeAssetNotFoundError,
  ThemeRegistry,
  UnsupportedThemeError
} from "../src/themes/theme-registry.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("themes/theme-registry 15套内置与本地扩展主题", () => {
  it("完整加载全部 15 套内置主题并重写共享字体与主题资产到回环路径", async () => {
    const registry = new ThemeRegistry();
    const list = await registry.listThemes();
    expect(list.map((t) => t.id)).toEqual([...BUILTIN_THEME_IDS]);
    expect(list).toHaveLength(15);

    const formal = await registry.resolveThemeBundle("formal-feasibility");
    expect(formal.summary.defaultCover).toBe(true);
    expect(formal.css).toContain("/renderer/assets/shared/");

    const github = await registry.resolveThemeBundle("typora-github");
    expect(github.summary.id).toBe("typora-github");
    expect(github.css).toContain("/renderer/assets/themes/typora-github/");

    const sharedAsset = await registry.readAsset("_shared", "official-fonts/FandolSong-Regular.woff2");
    expect(sharedAsset?.contentType).toBe("font/woff2");
    expect(sharedAsset?.content.byteLength).toBeGreaterThan(1000);

    await expect(registry.getThemeSummary("non-existent-theme")).rejects.toBeInstanceOf(
      UnsupportedThemeError
    );
  });

  it("支持加载本地自定义主题并防止路径穿越与符号链接越界", async () => {
    const root = await mkdtemp(join(tmpdir(), "morphdoc-themes-"));
    tempDirs.push(root);

    const customDir = join(root, "custom-aurora");
    await mkdir(customDir, { recursive: true });
    await writeFile(
      join(customDir, "theme.json"),
      JSON.stringify({
        manifestVersion: 1,
        id: "custom-aurora",
        name: "极光自定义",
        version: "1.0.0",
        description: "自定义扩展主题",
        author: "Tester",
        license: "Apache-2.0",
        entry: "theme.css",
        domPreset: "generic",
        defaultFontSize: "14px",
        supportedFeatures: ["code", "table"],
        bundled: false
      }),
      "utf-8"
    );
    await writeFile(join(customDir, "theme.css"), "#write { color: #0f172a; }", "utf-8");

    // 冲突 ID 的本地主题应被忽略并触发告警
    const conflictDir = join(root, "slate");
    await mkdir(conflictDir, { recursive: true });
    await writeFile(
      join(conflictDir, "theme.json"),
      JSON.stringify({
        manifestVersion: 1,
        id: "slate",
        name: "覆盖尝试",
        version: "1.0.0",
        description: "desc",
        author: "x",
        license: "MIT",
        entry: "theme.css",
        domPreset: "generic",
        defaultFontSize: "14px",
        supportedFeatures: [],
        bundled: false
      }),
      "utf-8"
    );
    await writeFile(join(conflictDir, "theme.css"), "body{}", "utf-8");

    // 外部越界文件与符号链接
    const outsideFile = join(root, "secret.png");
    await writeFile(outsideFile, "secret", "utf-8");
    await symlink(outsideFile, join(customDir, "escape.png"));

    const warnings: string[] = [];
    const registry = new ThemeRegistry({
      localThemesDir: root,
      onWarning: (msg) => warnings.push(msg)
    });

    const list = await registry.listThemes();
    expect(list.some((t) => t.id === "custom-aurora" && t.source === "local")).toBe(true);
    expect(warnings.some((w) => w.includes("slate"))).toBe(true);

    const customBundle = await registry.resolveThemeBundle("custom-aurora");
    expect(customBundle.css).toContain("#0f172a");

    // 合法的双点文件名不应被按路径段穿越校验误拦
    await writeFile(join(customDir, "logo..v2.png"), "png-bytes", "utf-8");
    const doubleDot = await registry.readAsset("custom-aurora", "logo..v2.png");
    expect(doubleDot?.content.toString("utf-8")).toBe("png-bytes");

    await expect(registry.readAsset("custom-aurora", "../secret.png")).rejects.toBeInstanceOf(
      ThemeAssetForbiddenError
    );
    await expect(registry.readAsset("custom-aurora", "escape.png")).rejects.toBeInstanceOf(
      ThemeAssetForbiddenError
    );
    await expect(registry.readAsset("custom-aurora", "missing.png")).rejects.toBeInstanceOf(
      ThemeAssetNotFoundError
    );
    // 严格拦截非静态资产扩展名（防止 theme.json 等清单文件被公开端点暴露）
    await expect(registry.readAsset("custom-aurora", "theme.json")).rejects.toBeInstanceOf(
      ThemeAssetForbiddenError
    );
    await expect(registry.readAsset("custom-aurora", "theme.css")).rejects.toBeInstanceOf(
      ThemeAssetForbiddenError
    );
    // 拦截同目录符号链接将合法扩展名指向受禁清单文件（双重 realpath 校验）
    await symlink(join(customDir, "theme.json"), join(customDir, "bg.png"));
    await expect(registry.readAsset("custom-aurora", "bg.png")).rejects.toBeInstanceOf(
      ThemeAssetForbiddenError
    );
    // 不存在的主题调用 getDocxFonts 应映射为 UnsupportedThemeError
    await expect(registry.getDocxFonts("non-existent-theme")).rejects.toBeInstanceOf(
      UnsupportedThemeError
    );
  });
});
