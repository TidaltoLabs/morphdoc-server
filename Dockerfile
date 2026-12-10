# ============================================
# morphdoc-server：无业务状态同源分页 Markdown 渲染与异步 PDF 服务
# 基于 Node 26 + Fastify + Playwright Chromium + @tidaltolabs/markdown-document
# 注：构建正式公网镜像前，请确保 package.json 中的 @tidaltolabs/markdown-document 已锁定为已发布的 npm 正式版本。
# ============================================

ARG NODE_BASE_IMAGE=node:26.13.1-bookworm-slim

# ---- Stage 1: 构建服务端与浏览器端渲染包 ----
FROM ${NODE_BASE_IMAGE} AS builder

WORKDIR /app
ENV CI=true \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# 按 package.json 的 packageManager 精确安装 pnpm
COPY package.json ./
RUN PNPM_VERSION="$(node -p "require('./package.json').packageManager.replace(/^pnpm@/, '')")" \
    && npm install -g "pnpm@${PNPM_VERSION}" \
    && test "$(pnpm -v)" = "${PNPM_VERSION}"

COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts

COPY tsconfig.json tsconfig.renderer.json ./
COPY scripts ./scripts
COPY src ./src

# 重建 esbuild 原生脚本、编译服务端与 browser IIFE + KaTeX 资产，最后裁剪仅保留生产依赖
RUN pnpm rebuild && pnpm run build && pnpm prune --prod

# ---- Stage 2: 运行时（中文字体 + 无头 Chromium） ----
FROM ${NODE_BASE_IMAGE}

LABEL org.opencontainers.image.title="morphdoc-server" \
      org.opencontainers.image.description="Stateless headless Markdown to PDF and paged HTML rendering service" \
      org.opencontainers.image.vendor="TidaltoLabs" \
      org.opencontainers.image.source="https://github.com/TidaltoLabs/morphdoc-server" \
      org.opencontainers.image.url="https://github.com/TidaltoLabs/morphdoc-server" \
      org.opencontainers.image.documentation="https://github.com/TidaltoLabs/morphdoc-server#readme" \
      org.opencontainers.image.licenses="Apache-2.0"

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    dumb-init \
    fontconfig \
    fonts-noto-cjk \
    fonts-wqy-zenhei \
    fonts-dejavu-core \
    fonts-noto-color-emoji \
    fonts-liberation \
    && rm -rf /var/lib/apt/lists/*

# fontconfig 别名映射：确保主题声明的 FandolSong / FandolHei 与通用字体族精确回落至 Noto CJK
RUN mkdir -p /etc/fonts/conf.d && printf '%s\n' \
'<?xml version="1.0"?>' \
'<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">' \
'<fontconfig>' \
'  <alias>' \
'    <family>FandolSong</family>' \
'    <prefer><family>Noto Serif CJK SC</family><family>Noto Sans CJK SC</family></prefer>' \
'  </alias>' \
'  <alias>' \
'    <family>FandolHei</family>' \
'    <prefer><family>Noto Sans CJK SC</family><family>WenQuanYi Zen Hei</family></prefer>' \
'  </alias>' \
'  <alias>' \
'    <family>sans-serif</family>' \
'    <prefer><family>Noto Sans CJK SC</family><family>Liberation Sans</family><family>WenQuanYi Zen Hei</family><family>Noto Color Emoji</family></prefer>' \
'  </alias>' \
'  <alias>' \
'    <family>serif</family>' \
'    <prefer><family>Noto Serif CJK SC</family><family>Liberation Serif</family><family>Noto Color Emoji</family></prefer>' \
'  </alias>' \
'  <alias>' \
'    <family>monospace</family>' \
'    <prefer><family>DejaVu Sans Mono</family><family>Noto Sans CJK SC</family><family>Noto Color Emoji</family></prefer>' \
'  </alias>' \
'</fontconfig>' > /etc/fonts/conf.d/65-morphdoc-zh-cn.conf && fc-cache -fv

WORKDIR /app

ARG PLAYWRIGHT_CORE_VERSION=1.65.2
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

# 先安装 Playwright 浏览器与系统依赖层，最大程度复用镜像构建缓存
RUN mkdir -p /app /tmp/morphdoc-artifacts && chown node:node /app /tmp/morphdoc-artifacts \
    && npx --yes "playwright-core@${PLAYWRIGHT_CORE_VERSION}" install-deps chromium \
    && npx --yes "playwright-core@${PLAYWRIGHT_CORE_VERSION}" install chromium \
    && rm -rf /var/lib/apt/lists/* /root/.npm \
    && chown -R node:node /ms-playwright

COPY --from=builder --chown=node:node /app/package.json ./
COPY --chown=node:node LICENSE NOTICE ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD curl -fsS http://127.0.0.1:3000/health/live || exit 1

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/index.js"]
