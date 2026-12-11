import {
  knowledgeLayerLabels,
  knowledgeReviewTag,
  knowledgeStateLabels,
  type KnowledgeGapCluster,
  type KnowledgeLayer,
  type KnowledgeReview,
  type KnowledgeState,
} from '@forcome/contracts';
import { RefreshCw, Sparkles } from 'lucide-react';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatMonthDay } from '@/lib/channel';
import { GAPS } from './p16-copy';

/*
 * P16 共用的小件：条目状态徽标、层的灰色小标、待审核来源标签、缺口簇的起草状态与起草按钮（条目页签的摘要卡、待审核、知识缺口共用）
 */

/** 界面状态 → 徽标色调（状态一律带点） */
export const STATE_TONES: Record<KnowledgeState, BadgeTone> = {
  active: 'success',
  expiring: 'warning',
  expired: 'danger',
  archived: 'muted',
};

export function StateBadge({ state }: { state: KnowledgeState }) {
  return (
    <Badge tone={STATE_TONES[state]} dot>
      {knowledgeStateLabels[state]}
    </Badge>
  );
}

/** 层的灰色小标（表格「层」列、预览、选择器） */
export function LayerTag({ layer }: { layer: KnowledgeLayer }) {
  return <Badge tone="neutral">{knowledgeLayerLabels[layer]}</Badge>;
}

/** 待审核来源标签：✦ 起草的（缺口起草、种子起草）前面是 ✦ 图标 */
export function ReviewTag({
  review,
}: {
  review: Pick<KnowledgeReview, 'source' | 'systemProposed'>;
}) {
  const text = knowledgeReviewTag(review);
  const ai = text.startsWith('✦ ');
  return (
    <Badge tone={ai ? 'accent' : 'outline'}>
      {ai && <Sparkles className="size-3" strokeWidth={2} />}
      {ai ? text.slice(2) : text}
    </Badge>
  );
}

/** 缺口簇的起草状态（摘要卡与 K13 共用） */
export function ClusterStatus({ cluster }: { cluster: KnowledgeGapCluster }) {
  switch (cluster.draftState) {
    case 'pending':
      return (
        <Badge tone="accent">
          <Sparkles className="size-3" strokeWidth={2} />
          {GAPS.pending(cluster.draft?.layer ?? 'faq')}
        </Badge>
      );
    case 'drafting':
      return (
        <Badge tone="info">
          <Sparkles className="size-3" strokeWidth={2} />
          {GAPS.drafting}
        </Badge>
      );
    case 'failed':
      return <Badge tone="danger">{GAPS.failed}</Badge>;
    case 'none': {
      const latest = cluster.gaps[0];
      return latest ? (
        <span className="text-12 whitespace-nowrap text-muted-foreground">
          {GAPS.latest(formatMonthDay(latest.at))}
        </span>
      ) : null;
    }
  }
}

/** 「重新起草」「✦ AI 起草条目」的按钮（原型 gap_btn：已有草稿 ghost 带刷新图标；还没有草稿 accent_outline） */
export function DraftButton({
  cluster,
  pending,
  onDraft,
}: {
  cluster: KnowledgeGapCluster;
  pending: boolean;
  onDraft: () => void;
}) {
  const fresh = cluster.draftState === 'none';
  return (
    <Button
      variant={fresh ? 'accent-outline' : 'ghost'}
      size="sm"
      className={fresh ? undefined : 'px-1.5'}
      disabled={cluster.draftState === 'drafting'}
      loading={pending}
      onClick={onDraft}
    >
      {fresh ? <span aria-hidden>✦</span> : <RefreshCw />}
      {fresh ? GAPS.draft : GAPS.redraft}
    </Button>
  );
}
