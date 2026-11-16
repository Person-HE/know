/**
 * 认知沉淀（M9）业务组件 — 覆盖矩阵 / 线索唤醒 / 追问对话 / 四层展示 / 主题册
 */
export { CoverageMap } from './CoverageMap';
export { CaptureComposer, type CaptureHit } from './CaptureComposer';
export { RefineChat } from './RefineChat';
export { CognitionPrelude } from './CognitionPrelude';
export {
  CognitionLayersPanel,
  parseCognitionLayers,
  hasAnyLayer,
} from './CognitionLayers';
export { TopicCard } from './TopicCard';
export {
  CATEGORY_LABELS,
  DOMAIN_LABELS,
  GOAL_LABELS,
  TOPIC_STATUS_LABELS,
  CATEGORY_ORDER,
  DOMAIN_ORDER,
} from './cognitionLabels';
