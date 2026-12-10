#!/usr/bin/env node
/**
 * MorphDoc 无头服务 CLI 启动入口：
 * 解析环境变量、启动 HTTP 监听并预热 Playwright Chromium，支持优雅停机信号处理。
 */
import { loadConfig } from "./config.js";
import { createMorphdocServer } from "./server.js";

const config = loadConfig();
const { app, pool } = createMorphdocServer({
  config,
  logger: true
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, "收到退出信号，开始优雅关闭 morphdoc-server");
  try {
    await app.close();
  } catch (err) {
    app.log.error({ err }, "优雅关闭 morphdoc-server 异常");
  }
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await app.listen({ host: config.host, port: config.port });
  app.log.info(
    { host: config.host, port: config.port, concurrency: config.pdfConcurrency },
    "morphdoc-server HTTP 服务已启动"
  );
  // 异步预热 Chromium 实例以加速首笔渲染请求
  void pool.ensureStarted().catch((err) => {
    app.log.warn({ err }, "Chromium 后台预热失败，将在首笔渲染请求时重试");
  });
} catch (err) {
  app.log.error({ err }, "morphdoc-server 启动失败");
  await pool.close().catch(() => undefined);
  process.exit(1);
}
