import {
  linkDisplay,
  REPLY_CHINESE_MAX,
  REPLY_INSERTS_MAX,
  replyLanguageChineseNames,
  replyLanguageNames,
  replyLanguages,
  type AssetCard,
  type ReplyLanguage,
  type ReplyLink,
  type ReplyTranslation,
} from '@forcome/contracts';
import { Check, ImageIcon, Info, Link2, Loader2, RefreshCw, TriangleAlert, X } from 'lucide-react';
import { DisabledReason } from '@/components/disabled-reason';
import { LINK_TRIGGER_OPEN_CLASS, LinkInsertPopover } from '@/components/link-insert-popover';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { formatClock } from '@/lib/channel';
import { cn } from '@/lib/utils';
import type { TranslationStatus } from './reply-assist-state';
import { ASSIST, INSERT_CARD } from './reply-copy';

/*
 * 回复框的回复辅助部分（合并期待办 12；原型 TicketEscalated 与 StatesInbox I4、I13 的工具行，TicketEscalated、StatesInboxAI I32
 * 的中文两栏，TicketEmail 的图片卡与链接卡）：
 * - 工具行：「回复语言」English / Español（默认等于来信语言，R-LG-02）· 「用中文写」开关（开着写「用中文写，自动译成西班牙语」）·
 *   竖线 ·「插入图片」「插入链接」。亚马逊工单两个插入按钮置灰、悬停「亚马逊站内信不支持图片和链接」，末尾「ⓘ 站内信不支持」（AC-AI-06）。
 *   最近一次回复检查说模型不可用时，关着的「用中文写」置灰、悬停写原因（I4 ②）。
 * - 中文两栏：左「中文（可编辑）」与字数「46 / 1000」；右「✦ 西班牙语译文 · 将发送」，右上「10:20 生成 · 依据中文稿」「查看回译」，
 *   下面是只读的译文（发出去的就是它）；展开回译在译文下方。生成中淡显上一份；没生成出来就地写原因与「重试」。
 * - 插入卡：正文（或两栏）下方两列，图片卡（缩略图、标题、「IMG-V2-014 · 图文版」「✓ 素材库」）与链接卡（显示文字、网址、
 *   「✓ 白名单」），右上 × 移除（协调者 2026-12-06 定）。
 */

export function AssistToolbar({
  language,
  onLanguage,
  chineseMode,
  onChineseMode,
  chineseBlocked,
  viaAmazon,
  locked,
  imagesFull,
  linksFull,
  domains,
  onPickImage,
  onInsertLink,
}: {
  language: ReplyLanguage;
  onLanguage: (language: ReplyLanguage) => void;
  chineseMode: boolean;
  onChineseMode: (on: boolean) => void;
  /** 模型不可用、开关关着：不能打开，悬停写原因（I4 ②） */
  chineseBlocked: boolean;
  viaAmazon: boolean;
  /** 别人持锁、检查或发送中：工具行不能用；字符串为悬停写的原因 */
  locked: string | boolean;
  imagesFull: boolean;
  linksFull: boolean;
  /** 对本工单生效的白名单域名（还没取到为 null，只校验写法） */
  domains: readonly string[] | null;
  onPickImage: () => void;
  onInsertLink: (link: ReplyLink) => void;
}) {
  const lockReason = typeof locked === 'string' ? locked : null;
  const disabled = locked !== false;
  const insertImage = (
    <Button
      variant="outline"
      size="sm"
      disabled={disabled || viaAmazon || imagesFull}
      onClick={onPickImage}
      data-testid="reply-insert-image"
    >
      <ImageIcon />
      {ASSIST.insertImage}
    </Button>
  );
  const insertLink = (
    <Button
      variant="outline"
      size="sm"
      disabled={disabled || viaAmazon || linksFull}
      className={LINK_TRIGGER_OPEN_CLASS}
      data-testid="reply-insert-link"
    >
      <Link2 />
      {ASSIST.insertLink}
    </Button>
  );
  return (
    <div className="flex items-center gap-2" data-testid="reply-toolbar">
      <span className="text-12 whitespace-nowrap text-ink-2">{ASSIST.languageLabel}</span>
      <DisabledReason reason={lockReason}>
        <Select
          value={language}
          disabled={disabled}
          onValueChange={(value) => {
            if (value) onLanguage(value as ReplyLanguage);
          }}
        >
          <SelectTrigger
            className="h-7 w-26"
            aria-label={ASSIST.languageLabel}
            data-testid="reply-language"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {replyLanguages.map((value) => (
              <SelectItem key={value} value={value}>
                {replyLanguageNames[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </DisabledReason>
      <DisabledReason reason={lockReason ?? (chineseBlocked ? ASSIST.chineseUnavailable : null)}>
        <label
          className={cn(
            'flex items-center gap-2 text-13 whitespace-nowrap',
            chineseBlocked ? 'text-muted-foreground' : 'text-foreground',
          )}
        >
          <Switch
            checked={chineseMode}
            disabled={disabled || chineseBlocked}
            onCheckedChange={onChineseMode}
            data-testid="reply-chinese-toggle"
          />
          {chineseMode ? ASSIST.chineseOn(replyLanguageChineseNames[language]) : ASSIST.chinese}
        </label>
      </DisabledReason>
      <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
      {viaAmazon ? (
        <>
          <DisabledReason reason={ASSIST.amazonReason}>{insertImage}</DisabledReason>
          <DisabledReason reason={ASSIST.amazonReason}>{insertLink}</DisabledReason>
          <span className="flex items-center gap-1 text-11 whitespace-nowrap text-ink-2">
            <Info className="size-3 shrink-0 text-muted-foreground" />
            {ASSIST.amazonNote}
          </span>
        </>
      ) : (
        <>
          <DisabledReason reason={lockReason ?? (imagesFull ? ASSIST.imagesFull : null)}>
            {insertImage}
          </DisabledReason>
          {disabled || linksFull ? (
            <DisabledReason reason={lockReason ?? (linksFull ? ASSIST.linksFull : null)}>
              {insertLink}
            </DisabledReason>
          ) : (
            <LinkInsertPopover domains={domains} onInsert={onInsertLink}>
              {insertLink}
            </LinkInsertPopover>
          )}
        </>
      )}
    </div>
  );
}

export function ChinesePanes({
  chinese,
  onChinese,
  onBlur,
  readOnly,
  language,
  status,
  translation,
  backOpen,
  onToggleBack,
  onRetry,
}: {
  chinese: string;
  onChinese: (value: string) => void;
  onBlur: () => void;
  readOnly: boolean;
  language: ReplyLanguage;
  status: TranslationStatus;
  translation: ReplyTranslation | null;
  backOpen: boolean;
  onToggleBack: () => void;
  onRetry: () => void;
}) {
  const stale = status === 'pending' && translation !== null;
  // 生成失败时不留上一版的回译（那是旧中文稿的），只就地写失败与「重试」
  const shown = status === 'empty' || status === 'failed' ? null : translation;
  return (
    <div className="grid grid-cols-2 gap-3" data-testid="reply-chinese">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-11 font-semibold whitespace-nowrap text-ink-2">
          {ASSIST.chineseLabel}
        </span>
        <Textarea
          aria-label={ASSIST.chineseAria}
          value={chinese}
          readOnly={readOnly}
          rows={3}
          maxLength={REPLY_CHINESE_MAX}
          counter={ASSIST.chineseCounter(chinese.length)}
          className="field-sizing-content max-h-[40vh] min-h-18 resize-none"
          onChange={(event) => onChinese(event.target.value)}
          onBlur={onBlur}
          data-testid="reply-chinese-body"
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-1 text-11 font-semibold whitespace-nowrap text-ink-2">
            <span aria-hidden className="font-bold text-primary">
              ✦
            </span>
            {ASSIST.translationLabel(replyLanguageChineseNames[language])}
          </span>
          <span className="flex items-center gap-2 text-11 whitespace-nowrap">
            {status === 'fresh' && translation && (
              <span className="text-muted-foreground" data-testid="reply-translation-at">
                {ASSIST.generatedAt(formatClock(translation.generatedAt))}
              </span>
            )}
            {status === 'pending' && (
              <span className="flex items-center gap-1 text-muted-foreground">
                <Loader2 className="size-3 animate-spin" />
                {ASSIST.generating}
              </span>
            )}
            {shown && (
              <button
                type="button"
                className="rounded-sm font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                aria-expanded={backOpen}
                onClick={onToggleBack}
                data-testid="reply-back-toggle"
              >
                {backOpen ? ASSIST.hideBack : ASSIST.viewBack}
              </button>
            )}
          </span>
        </div>
        <div
          className={cn(
            'min-h-18 rounded-md border bg-muted px-2.5 py-2 text-body leading-normal whitespace-pre-wrap text-foreground',
            stale && 'text-muted-foreground',
          )}
          data-testid="reply-translation"
        >
          {status === 'failed' ? (
            <div
              className="flex flex-col items-start gap-1.5"
              data-testid="reply-translation-failed"
            >
              <span className="flex items-center gap-1.5 text-12 font-semibold text-warning-text">
                <TriangleAlert className="size-3.5 shrink-0 text-warning" strokeWidth={2} />
                {ASSIST.failed}
              </span>
              <span className="text-12 text-muted-foreground">{ASSIST.failedHint}</span>
              <Button variant="outline" size="sm" onClick={onRetry} disabled={readOnly}>
                <RefreshCw />
                {ASSIST.retry}
              </Button>
            </div>
          ) : (
            shown?.translation
          )}
        </div>
        {backOpen && shown && (
          <div
            className="flex flex-col gap-1 rounded-md border border-dashed bg-card px-2.5 py-2"
            data-testid="reply-back-translation"
          >
            <span className="text-11 font-semibold text-ink-2">{ASSIST.backLabel}</span>
            <span
              className={cn(
                'text-body leading-normal whitespace-pre-wrap',
                stale ? 'text-muted-foreground' : 'text-foreground',
              )}
            >
              {shown.backTranslation}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

function RemoveButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="absolute top-1 right-1 rounded-sm p-0.5 text-subtle-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
    >
      <X className="size-3.5" />
    </button>
  );
}

export function InsertCards({
  images,
  links,
  disabled,
  onRemoveImage,
  onRemoveLink,
}: {
  images: readonly AssetCard[];
  links: readonly ReplyLink[];
  disabled: boolean;
  onRemoveImage: (id: string) => void;
  onRemoveLink: (url: string) => void;
}) {
  if (images.length === 0 && links.length === 0) return null;
  return (
    <div className="grid grid-cols-2 gap-2.5" data-testid="reply-inserts">
      {images.map((asset) => (
        <div
          key={asset.id}
          className="relative flex min-w-0 items-center gap-2.5 rounded-md border bg-card p-1.5 pr-6"
          data-testid="reply-image-card"
        >
          <span className="flex h-18 w-28 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted">
            {asset.imageUrl && (
              <img src={asset.imageUrl} alt="" className="max-h-full max-w-full object-contain" />
            )}
          </span>
          <div className="flex min-w-0 flex-col items-start gap-1">
            <span
              className="max-w-full truncate text-13 leading-normal font-semibold text-foreground"
              title={asset.title}
            >
              {asset.title}
            </span>
            <span className="text-12 leading-normal text-ink-2">
              {INSERT_CARD.imageMeta(asset.code)}
            </span>
            <Badge tone="success">
              <Check className="size-3" />
              {INSERT_CARD.library}
            </Badge>
          </div>
          <RemoveButton
            label={INSERT_CARD.remove(asset.title)}
            disabled={disabled}
            onClick={() => onRemoveImage(asset.id)}
          />
        </div>
      ))}
      {links.map((link) => {
        const title = link.text || linkDisplay(link.url);
        return (
          <div
            key={link.url}
            className="relative flex min-w-0 items-center gap-2.5 rounded-md border bg-muted py-2 pr-6 pl-2.5"
            data-testid="reply-link-card"
          >
            <Link2 className="size-4 shrink-0 text-primary" />
            <div className="flex min-w-0 flex-col items-start gap-0.75">
              <span
                className="max-w-full truncate text-13 font-semibold text-primary-text"
                title={title}
              >
                {title}
              </span>
              <span className="max-w-full truncate text-12 text-ink-2" title={link.url}>
                {linkDisplay(link.url)}
              </span>
              <Badge tone="success">
                <Check className="size-3" />
                {INSERT_CARD.whitelist}
              </Badge>
            </div>
            <RemoveButton
              label={INSERT_CARD.remove(title)}
              disabled={disabled}
              onClick={() => onRemoveLink(link.url)}
            />
          </div>
        );
      })}
    </div>
  );
}

/** 插满上限（每种最多 REPLY_INSERTS_MAX 个） */
export function insertsFull(count: number): boolean {
  return count >= REPLY_INSERTS_MAX;
}
