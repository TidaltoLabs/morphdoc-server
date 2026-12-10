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

# ---- Stage 2: 轻量标准运行时（中文字体 + 无头 Chromium，无 Pandoc） ----
FROM ${NODE_BASE_IMAGE} AS runtime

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
CMD ["node", "dist/cli.js"]

# ---- Stage 3: 全功能基座运行时（内置双架构 Pandoc 3.9.0.2，开箱支持 DOCX + PDF） ----
FROM runtime AS runtime-full

USER root

ARG TARGETARCH
ARG PANDOC_VERSION=3.9.0.2
ARG PANDOC_AMD64_SHA256=a69abfababda8a56969a254b09f9553a7be89ddec00d4e0fe9fd585d71a67508
ARG PANDOC_ARM64_SHA256=b6d21e8f9c3b15744f5a7ab40248019157ed7793875dbe0383d4c82ff572b528
ARG PANDOC_COPYING_SHA256=9d56cac92294e206af026a5502bee0fed77200b08b51ec28aa63c9efda4dcfdd
ARG PANDOC_COPYRIGHT_SHA256=842e33ef01625e93f85bebb8bac83aa570186b7aa77a09971257cc29f8f60740

LABEL org.opencontainers.image.description="Stateless headless Markdown to PDF, paged HTML, and high-fidelity DOCX (with Pandoc 3.9.0.2) rendering service"

RUN set -eux; \
    case "${TARGETARCH}" in \
      amd64) expected_sha="${PANDOC_AMD64_SHA256}" ;; \
      arm64) expected_sha="${PANDOC_ARM64_SHA256}" ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    archive="/tmp/pandoc-${PANDOC_VERSION}-linux-${TARGETARCH}.tar.gz"; \
    curl --fail --location --retry 3 --silent --show-error \
      --output "${archive}" "https://github.com/jgm/pandoc/releases/download/${PANDOC_VERSION}/pandoc-${PANDOC_VERSION}-linux-${TARGETARCH}.tar.gz"; \
    echo "${expected_sha}  ${archive}" | sha256sum --check --strict; \
    mkdir -p "/opt/pandoc/${PANDOC_VERSION}"; \
    tar --extract --gzip --file "${archive}" \
      --directory "/opt/pandoc/${PANDOC_VERSION}" --strip-components=1; \
    rm -f "${archive}"; \
    curl --fail --location --retry 3 --silent --show-error \
      --output "/opt/pandoc/${PANDOC_VERSION}/COPYING.md" "https://raw.githubusercontent.com/jgm/pandoc/${PANDOC_VERSION}/COPYING.md"; \
    echo "${PANDOC_COPYING_SHA256}  /opt/pandoc/${PANDOC_VERSION}/COPYING.md" | sha256sum --check --strict; \
    curl --fail --location --retry 3 --silent --show-error \
      --output "/opt/pandoc/${PANDOC_VERSION}/COPYRIGHT" "https://raw.githubusercontent.com/jgm/pandoc/${PANDOC_VERSION}/COPYRIGHT"; \
    echo "${PANDOC_COPYRIGHT_SHA256}  /opt/pandoc/${PANDOC_VERSION}/COPYRIGHT" | sha256sum --check --strict; \
    ln -sfn "/opt/pandoc/${PANDOC_VERSION}/bin/pandoc" /usr/local/bin/pandoc; \
    test "$(pandoc --version | head -n 1)" = "pandoc ${PANDOC_VERSION}"

USER node

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/cli.js"]
