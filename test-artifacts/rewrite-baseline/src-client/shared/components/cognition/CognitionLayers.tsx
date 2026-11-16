import { cn } from '@/shared/utils/cn';
import type { CognitionExtraLayers, CognitionCategory } from '@/shared/types';
import { CATEGORY_LABELS } from './cognitionLabels';

/** 从 CognitionLog.aiExtra 安全读取四层字段 */
export function parseCognitionLayers(aiExtra: Record<string, unknown> | null | undefined): CognitionExtraLayers {
  if (!aiExtra || typeof aiExtra !== 'object') return {};
  const raw = aiExtra as CognitionExtraLayers;
  return {
    process: Array.isArray(raw.process) ? raw.process.filter((x) => typeof x === 'string' && x.trim()) : undefined,
    experience_narrative:
      typeof raw.experience_narrative === 'string' && raw.experience_narrative.trim()
        ? raw.experience_narrative.trim()
        : undefined,
    reusable_method: Array.isArray(raw.reusable_method)
      ? raw.reusable_method.filter((x) => typeof x === 'string' && x.trim())
      : undefined,
    claim: typeof raw.claim === 'string' && raw.claim.trim() ? raw.claim.trim() : undefined,
    evidence: Array.isArray(raw.evidence) ? raw.evidence.filter((x) => typeof x === 'string' && x.trim()) : undefined,
    boundary: typeof raw.boundary === 'string' && raw.boundary.trim() ? raw.boundary.trim() : undefined,
    persona_phrasing:
      typeof raw.persona_phrasing === 'string' && raw.persona_phrasing.trim()
        ? raw.persona_phrasing.trim()
        : undefined,
    summary: typeof raw.summary === 'string' && raw.summary.trim() ? raw.summary.trim() : undefined,
  };
}

export function hasAnyLayer(layers: CognitionExtraLayers): boolean {
  return !!(
    layers.process?.length ||
    layers.experience_narrative ||
    layers.reusable_method?.length ||
    layers.claim ||
    layers.evidence?.length ||
    layers.boundary ||
    layers.persona_phrasing ||
    layers.summary
  );
}

const LAYER_SECTIONS = [
  {
    key: 'process' as const,
    label: '过程',
    hint: '事情如何展开',
    pick: (l: CognitionExtraLayers) => l.process,
  },
  {
    key: 'experience_narrative' as const,
    label: '经历',
    hint: '真实发生过什么',
    pick: (l: CognitionExtraLayers) => (l.experience_narrative ? [l.experience_narrative] : undefined),
  },
  {
    key: 'reusable_method' as const,
    label: '经验/方法',
    hint: '可复用规则',
    pick: (l: CognitionExtraLayers) => l.reusable_method,
  },
  {
    key: 'claim' as const,
    label: '观点',
    hint: '主张与依据',
    pick: (l: CognitionExtraLayers) => {
      const parts: string[] = [];
      if (l.claim) parts.push(l.claim);
      if (l.evidence?.length) parts.push(...l.evidence.map((e) => `依据：${e}`));
      return parts.length ? parts : undefined;
    },
  },
  {
    key: 'boundary' as const,
    label: '边界',
    hint: '何时不成立',
    pick: (l: CognitionExtraLayers) => (l.boundary ? [l.boundary] : undefined),
  },
  {
    key: 'persona_phrasing' as const,
    label: '我的表达',
    hint: '口吻镜像',
    pick: (l: CognitionExtraLayers) => (l.persona_phrasing ? [l.persona_phrasing] : undefined),
  },
] as const;

/**
 * 四层并列展示：过程 / 经历 / 经验 / 认知（观点·边界·表达）。
 * 按 category 高亮主层，其余层仍完整展示——过程与经历不被认知层覆盖。
 */
export function CognitionLayersPanel({
  layers,
  category,
  compact = false,
  className,
}: {
  layers: CognitionExtraLayers;
  category?: CognitionCategory | string;
  compact?: boolean;
  className?: string;
}) {
  if (!hasAnyLayer(layers)) return null;

  const primaryByCategory: Record<string, string[]> = {
    experience: ['process', 'experience_narrative'],
    method: ['reusable_method', 'process'],
    viewpoint: ['claim', 'boundary'],
    reasoning: ['claim', 'boundary', 'process'],
    summary: ['claim', 'process', 'experience_narrative'],
  };
  const primary = new Set(primaryByCategory[category ?? ''] ?? []);

  return (
    <div className={cn('space-y-3', className)}>
      {LAYER_SECTIONS.map((sec) => {
        const items = sec.pick(layers);
        if (!items?.length) return null;
        const isPrimary = primary.has(sec.key);
        return (
          <div
            key={sec.key}
            className={cn(
              'rounded-md border px-3 py-2',
              isPrimary ? 'border-primary/40 bg-primary-50/40' : 'border-border bg-surface',
            )}
          >
            <div className="mb-1 flex items-baseline gap-2">
              <span className={cn('text-caption font-medium', isPrimary ? 'text-primary' : 'text-text-tertiary')}>
                {sec.label}
              </span>
              {!compact && <span className="text-caption text-text-tertiary">{sec.hint}</span>}
            </div>
            {items.length === 1 ? (
              <p className="whitespace-pre-wrap text-body-sm text-text-primary">{items[0]}</p>
            ) : (
              <ul className="list-inside list-disc space-y-1 text-body-sm text-text-primary">
                {items.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
      {category && (
        <p className="text-caption text-text-tertiary">
          层次：{CATEGORY_LABELS[category as CognitionCategory] ?? category}
        </p>
      )}
    </div>
  );
}
