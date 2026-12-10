/**
 * 发布标签与 CHANGELOG 一致性校验脚本：
 * 确保 Git 标签（vX.Y.Z）、package.json.version 与 CHANGELOG.md 首个正式版本段严格对齐，并导出发布正文。
 */
import { readFileSync, writeFileSync } from "node:fs";

const [tag, output] = process.argv.slice(2);
const manifest = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8")
);
const changelog = readFileSync(
  new URL("../../CHANGELOG.md", import.meta.url),
  "utf8"
);

if (!/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(tag ?? "")) {
  throw new Error("发布标签必须采用 vX.Y.Z 格式");
}
if (tag !== `v${manifest.version}`) {
  throw new Error(`标签 ${tag} 与 package.json 版本 ${manifest.version} 不一致`);
}
if (!output) {
  throw new Error("请指定发布正文输出路径");
}

const lines = changelog.split(/\r?\n/u);
const header = /^## \[(\d+\.\d+\.\d+)\] - (\d{4}-\d{2}-\d{2})[ \t]*$/u;
const firstRelease = lines.findIndex((line) => /^## \[\d/u.test(line));
if (
  firstRelease < 0 ||
  lines[firstRelease]?.match(header)?.[1] !== manifest.version
) {
  throw new Error(
    `CHANGELOG 首个正式版本段应为 [${manifest.version}] 并带日期`
  );
}

const remainingLines = lines.slice(firstRelease + 1);
const nextHeading = remainingLines.findIndex((line) => line.startsWith("## "));
const section =
  nextHeading < 0 ? remainingLines : remainingLines.slice(0, nextHeading);
const notes = section.join("\n").trim().replace(/\n+---$/u, "").trimEnd();
if (!notes) {
  throw new Error(`CHANGELOG [${manifest.version}] 缺少发布正文条目`);
}

writeFileSync(output, `${notes}\n`, "utf8");
console.log(`发布标签、包版本和 CHANGELOG 版本已对齐：${tag}`);
