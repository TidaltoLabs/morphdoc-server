/**
 * 独立图表资产渲染的服务端与浏览器舞台共享契约类型（无 DOM 依赖）。
 */
import type { NormalizedEChartsFenceSpec } from "@tidaltolabs/markdown-echarts";
import type {
  StandaloneEChartsGeometryInput,
  StandaloneEChartsGeometryLimits,
  StandaloneEChartsGeometryPlan
} from "@tidaltolabs/markdown-echarts";
import type {
  MermaidGeometryInput,
  MermaidGeometryLimits,
  MermaidGeometryPlan,
  MermaidLayout
} from "@tidaltolabs/markdown-mermaid";

export interface MermaidAssetRenderInput {
  code: string;
  theme: string;
  layout?: MermaidLayout | undefined;
  fontFamily?: string | undefined;
  fontSize?: string | undefined;
  background: string;
  geometryInput: MermaidGeometryInput;
  limits: MermaidGeometryLimits;
}

export interface EChartsAssetRenderInput {
  spec: NormalizedEChartsFenceSpec;
  theme: string;
  background: string;
  geometryInput: StandaloneEChartsGeometryInput;
  limits: StandaloneEChartsGeometryLimits;
  layoutMode?: "card" | "expanded" | undefined;
}

export interface BrowserAssetRenderResult {
  svg: string;
  theme: string;
  background: string;
  layoutUsed?: MermaidLayout | undefined;
  geometry: MermaidGeometryPlan | StandaloneEChartsGeometryPlan;
}
