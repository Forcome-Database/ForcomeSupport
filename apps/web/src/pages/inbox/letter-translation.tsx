import type { MessageTranslation } from '@forcome/contracts';
import type { ReactNode } from 'react';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { formatClock } from '@/lib/channel';
import { cn } from '@/lib/utils';
import { LETTER_VIEW_LABELS, TRANSLATION_A11Y, TRANSLATION_STAMP } from './translation-copy';

/*
 * 来信卡的「并排 / 原文 / 译文」切换（R-LG-01；原型 Main、TicketEscalated 的来信卡右上，合并期待办 07，协调者 2026-12-05）：
 * translate 接到来信后，有中文译文的非中文来信才出切换；中文来信不翻译，译文放弃了的「暂无译文」是 I4（第 18 张）。
 * 默认按原文语言：英语「原文」，其余「并排」（协调者 2026-12-05 定，同原型 P01、P02 的英语来信与 P03 的西班牙语来信）。
 * 并排时原文与中文译文左右两栏（原型 1.3fr / 1fr、间距 14），译文栏左边线、次要深色字，首行 ✦ 标注「中文译文 · 生成时刻 · 依据某语原文」
 * （R-AI-01）；只看译文时标注在译文上方。切换只影响这一封，只读对照（坐席编辑在回复框，不在这里）。
 * 风险工单参考草稿（I29 ②，待办 21）照用：两栏 1.2fr / 1fr，标注「11:16 生成 · 依据西班牙语」（draft）。
 */

export type LetterView = keyof typeof LETTER_VIEW_LABELS;
const LETTER_VIEWS = ['both', 'original', 'translation'] as const satisfies readonly LetterView[];

/** 默认的显示方式：英语来信看原文，其余并排 */
export function defaultLetterView(language: string | null): LetterView {
  return language === 'en' ? 'original' : 'both';
}

const languageNames = new Intl.DisplayNames(['zh-CN'], { type: 'language' });

/** 原文语言的中文名（ISO 639-1 → 「西班牙语」）；没判出来或认不出的为空串（「依据原文」） */
export function languageWords(code: string | null): string {
  if (!code) return '';
  try {
    const name = languageNames.of(code);
    return name && name !== code ? name : '';
  } catch {
    return '';
  }
}

/** 这封来信能不能切换：有译文正文的才行（放弃了的 text 为空，不出切换） */
export function usableTranslation(
  translation: MessageTranslation | undefined,
): (MessageTranslation & { text: string }) | null {
  return translation?.text ? { ...translation, text: translation.text } : null;
}

/** 来信卡头右侧的切换（原型 seg(…, 'sm')：12 号字、上下 3） */
export function LetterViewToggle({
  value,
  onChange,
}: {
  value: LetterView;
  onChange: (view: LetterView) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      aria-label={TRANSLATION_A11Y.toggle}
      value={value}
      onValueChange={(next) => {
        // 再点选中的那一项时 Radix 回调空串：保持原选
        if (next) onChange(next as LetterView);
      }}
    >
      {LETTER_VIEWS.map((view) => (
        <ToggleGroupItem key={view} value={view} className="py-0.5 text-12">
          {LETTER_VIEW_LABELS[view]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** 有正文的译文（来信的、草稿的） */
type ShownTranslation = Pick<MessageTranslation, 'at' | 'sourceLanguage'> & {
  readonly text: string;
};

/** ✦ 标注（原型 ai_stamp()）：✦ 主色、名称 600 次要色、「· 生成时刻 · 依据」最淡次要色，11 号字不换行 */
function TranslationStamp({
  translation,
  kind,
}: {
  translation: ShownTranslation;
  kind: TextKind;
}) {
  const meta = kind === 'draft' ? TRANSLATION_STAMP.draftMeta : TRANSLATION_STAMP.meta;
  return (
    <div className="inline-flex shrink-0 items-center gap-1 text-11 whitespace-nowrap">
      <span aria-hidden className="font-bold text-primary">
        ✦
      </span>
      <span className="font-semibold text-muted-foreground">{TRANSLATION_STAMP.label}</span>
      <span className="text-subtle-foreground">
        · {meta(formatClock(translation.at), languageWords(translation.sourceLanguage))}
      </span>
    </div>
  );
}

/** 来信正文（原型两栏 1.3fr / 1fr）或草稿正文（1.2fr / 1fr） */
type TextKind = 'letter' | 'draft';
const COLUMNS: Record<TextKind, string> = {
  letter: 'grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]',
  draft: 'grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]',
};

/** 来信（或草稿）正文：按显示方式给原文、并排或译文 */
export function TranslatedBody({
  original,
  translation,
  view,
  kind = 'letter',
}: {
  original: ReactNode;
  translation: ShownTranslation;
  view: LetterView;
  kind?: TextKind;
}) {
  if (view === 'original') return original;
  const zh = (
    <div className="flex min-w-0 flex-col gap-0.5 text-ink-2">
      <TranslationStamp translation={translation} kind={kind} />
      <div>{translation.text}</div>
    </div>
  );
  if (view === 'translation') return zh;
  return (
    <div className={cn('grid gap-3.5', COLUMNS[kind])}>
      <div className="min-w-0">{original}</div>
      <div className="min-w-0 border-l pl-3.5">{zh}</div>
    </div>
  );
}
