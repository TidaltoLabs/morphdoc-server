/**
 * 浏览器端同源渲染包构建脚本：
 * - 将 `src/renderer/entry.ts` 打包为单文件 IIFE（`dist/renderer/renderer.js`）；
 * - 复制壳页面 `dist/renderer/index.html`；
 * - 复制 `katex/dist/katex.min.css` 与 `katex/dist/fonts/*` 至 `dist/renderer/katex/` 供离线回环加载。
 */
import { cp, copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");
const outDir = resolve(rootDir, "dist/renderer");
const katexOutDir = resolve(outDir, "katex");

await mkdir(outDir, { recursive: true });
await mkdir(katexOutDir, { recursive: true });

await build({
  entryPoints: [resolve(rootDir, "src/renderer/entry.ts")],
  outfile: resolve(outDir, "renderer.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["chrome120"],
  sourcemap: false,
  minify: true,
  logLevel: "info",
  define: {
    "process.env.NODE_ENV": '"production"'
  }
});

await copyFile(
  resolve(rootDir, "src/renderer/index.html"),
  resolve(outDir, "index.html")
);

const katexCssPath = require.resolve("katex/dist/katex.min.css");
const katexDistDir = dirname(katexCssPath);
await copyFile(katexCssPath, resolve(katexOutDir, "katex.min.css"));
await cp(resolve(katexDistDir, "fonts"), resolve(katexOutDir, "fonts"), {
  recursive: true
});
