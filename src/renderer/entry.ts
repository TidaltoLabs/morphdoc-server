/**
 * 浏览器端同源分页渲染入口：
 * 运行在严格断网、仅限 127.0.0.1 回环挂载的无头 Chromium 页面内，
 * 通过 `@tidaltolabs/markdown-document/browser` 驱动分页、媒体渲染与独立预览 HTML 生成。
 */
import type {
  PagedDocumentPayload,
  PagedDocumentRenderResult
} from "@tidaltolabs/markdown-document/config";
import {
  HeadlessPagedRuntime,
  type BrowserRenderStage
} from "@tidaltolabs/markdown-document/browser";

declare global {
  interface Window {
    __MORPHDOC_RENDERER__?: {
      render(payload: PagedDocumentPayload): Promise<PagedDocumentRenderResult>;
    };
    __MORPHDOC_STAGE_HOOK__?: (stage: BrowserRenderStage) => Promise<void> | void;
  }
}

window.__MORPHDOC_RENDERER__ = {
  async render(payload: PagedDocumentPayload): Promise<PagedDocumentRenderResult> {
    const outputRoot = document.querySelector<HTMLElement>("#paging-output");
    if (!outputRoot) {
      throw new Error("缺少分页输出宿主节点 #paging-output");
    }

    const runtime = new HeadlessPagedRuntime(outputRoot, {
      outputSelector: "#paging-output",
      onStage: async (stage) => {
        await window.__MORPHDOC_STAGE_HOOK__?.(stage);
      }
    });

    return runtime.render(payload);
  }
};
