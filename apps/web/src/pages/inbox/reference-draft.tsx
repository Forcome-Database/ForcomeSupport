import { draftBasisWords, type LetterDrafts } from '@forcome/contracts';
import { ArrowRight, ChevronDown, ChevronRight, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { AiBadge, Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { formatDayClock } from '@/lib/channel';
import {
  defaultLetterView,
  LetterViewToggle,
  TranslatedBody,
  type LetterView,
} from './letter-translation';
import { REFERENCE_DRAFT } from './reference-draft-copy';

/*
 * 风险工单的参考草稿（PRD P03、R-RS；原型 TicketEscalated 横幅右侧「查看参考草稿」、StatesInboxAI I29 ②；合并期待办 21）：
 * 平台风险、要求真人、重复联系 2 次、高价值四类转人工时流水线预先起草的一版。点横幅上的「查看参考草稿」在横幅下方就地展开，只读：
 * - 卡头「风险工单 · 仅供参考」红标、「✦ 参考草稿」、「09-10 11:16 生成 · 依据 来信、订单 … 与 2 条知识」，右侧「并排 / 原文 / 译文」
 *   （非英语默认并排，与来信卡同一控件；中文译文没生成好时不出切换，只给原文）；
 * - 正文在只读框里（浅灰底、不能编辑）；卡底「采用到回复框」把正文与回复语言填进回复框（之后照常编辑、检查、由坐席发出），「收起」收起，
 *   右侧只读说明。采纳结果单独记（来源「风险工单」）随第 22 张接上。
 */

/** 横幅右侧的文字链接（原型 link()：12 / 500 主色，收起时 › 、展开后 ⌄） */
export function ReferenceDraftToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="inline-flex items-center gap-1 rounded-sm text-12 font-medium whitespace-nowrap text-primary underline-offset-3 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      data-testid="reference-draft-toggle"
    >
      {open ? REFERENCE_DRAFT.hide : REFERENCE_DRAFT.view}
      <Chevron aria-hidden className="size-3.5" strokeWidth={1.75} />
    </button>
  );
}

/** 参考草稿卡（I29 ②）：drafts 为接口给的那一组（只有一版） */
export function ReferenceDraftCard({
  drafts,
  onAdopt,
  onClose,
}: {
  drafts: LetterDrafts;
  onAdopt: (version: LetterDrafts['versions'][number]) => void;
  onClose: () => void;
}) {
  const version = drafts.versions[0]!;
  const translation = version.translation;
  const [view, setView] = useState<LetterView>(() => defaultLetterView(version.language));
  const meta = REFERENCE_DRAFT.meta(formatDayClock(drafts.generatedAt), draftBasisWords(drafts));
  return (
    <Card className="gap-2 px-3.5 py-2.5" data-testid="reference-draft">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Badge tone="danger">
            <TriangleAlert aria-hidden className="size-3" strokeWidth={2} />
            {REFERENCE_DRAFT.badge}
          </Badge>
          <AiBadge>{REFERENCE_DRAFT.ai}</AiBadge>
          {/* 依据写得长时截断，悬停看全 */}
          <span className="truncate text-12 whitespace-nowrap text-muted-foreground" title={meta}>
            {meta}
          </span>
        </div>
        {translation && <LetterViewToggle value={view} onChange={setView} />}
      </div>
      <div
        className="rounded-md border bg-muted px-3 py-2 text-13 leading-[1.6] whitespace-pre-line text-foreground"
        data-testid="reference-draft-body"
      >
        {translation ? (
          <TranslatedBody
            original={version.body}
            translation={translation}
            view={view}
            kind="draft"
          />
        ) : (
          version.body
        )}
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={() => onAdopt(version)} data-testid="reference-draft-adopt">
          <ArrowRight aria-hidden />
          {REFERENCE_DRAFT.adopt}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          <ChevronDown aria-hidden />
          {REFERENCE_DRAFT.close}
        </Button>
        <span className="ml-auto truncate text-11 whitespace-nowrap text-subtle-foreground">
          {REFERENCE_DRAFT.footnote}
        </span>
      </div>
    </Card>
  );
}
