---
title: D3 · 轻量鉴权与受控远程图片白名单策略
type: decision
status: accepted
updated: 2026-12-10
---

# D3 · 轻量鉴权与受控远程图片白名单策略

## 1. 背景

无头服务既要满足内网 ClusterIP 免鉴权直连，也要支持公网/多团队调用时的轻量接入保护与远程图片防 SSRF。

## 2. 备选方案

- 强制 OAuth2/JWT：对纯计算无头容器过重。
- 类 vLLM 轻量 `API_KEY`/`API_KEYS` + 环境变量驱动的远程图片白名单。

## 3. 决定

1. 鉴权：未配置 `API_KEY`/`API_KEYS` 时默认绑定 `127.0.0.1` 免鉴权（容器内设 `HOST=0.0.0.0` 时日志告警提醒）；配置后通过常量时间比对校验 `Authorization: Bearer` 或 `X-API-Key`，健康探针默认豁免。
2. 图片：`data:` 与请求 `resources[]` 始终支持；远程 `http(s)` 图片默认关闭（`REMOTE_IMAGE_ENABLED=false`），开启后按 `REMOTE_IMAGE_ALLOWLIST`（`*` 或 URL 前缀数组/逗号列表）过滤，Node 侧强制私网 IP/DNS 重绑定阻断后转 `data:` 内联；Chromium 永不出网。

## 4. 理由

在零数据库前提下提供企业内网与公网均足够强固的安全基线。

## 5. 代价与风险

- 多前缀配置若书写不规范易被绕过；通过 URL 解析级前缀校验（协议+host+port+路径边界）消除。

## 6. 推翻条件

若未来需要细粒度租户配额，可在上层网关或扩展鉴权插件替代。
