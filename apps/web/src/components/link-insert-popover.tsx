import { linkInsertError, linkMessages, parseLinkUrl, type ReplyLink } from '@forcome/contracts';
import { useId, useState, type ReactNode } from 'react';
import { DisabledReason } from '@/components/disabled-reason';
import { FormField } from '@/components/form-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

/*
 * 「插入链接」浮层（原型 StatesInbox I13「邮件渠道 · 非白名单链接」，宽 460；K24 模板抽屉的「插入链接」同用，合并期待办 12）：
 * 标题「插入链接」、网址（必填）与显示文字两个字段，右下「取消」「插入」。网址边输边校验（PRD E-22、I13）：写不成链接、或不在
 * 对这里生效的白名单里，字段下方写错误，「插入」置灰并悬停写原因；还没填时「插入」可点，点了才报「请填写完整网址」。
 * domains 为 null 时只校验写法（K24：适用店铺可改，白名单由保存时服务端按适用店铺查）。插入的网址规范成 https://…。
 */

/** 触发按钮在浮层打开时的样子（原型 I13：「插入链接」按下态，浅主色底） */
export const LINK_TRIGGER_OPEN_CLASS =
  'data-[state=open]:border-primary-line data-[state=open]:bg-primary-soft data-[state=open]:text-primary-text';

export const LINK_INSERT = {
  title: '插入链接',
  url: '网址',
  text: '显示文字',
  cancel: '取消',
  insert: '插入',
  /** 不在白名单时「插入」的悬停 */
  notWhitelisted: '链接不在白名单，改用素材库或白名单内的链接后可插入',
} as const;

/** 网址此刻的错误：没填为 null（不提前报），写不成链接或不在白名单写原因 */
export function linkInputError(input: string, domains: readonly string[] | null): string | null {
  if (!input.trim()) return null;
  if (domains === null) return parseLinkUrl(input) ? null : linkMessages.invalidUrl;
  return linkInsertError(input, domains);
}

export function LinkInsertPopover({
  domains,
  onInsert,
  children,
}: {
  domains: readonly string[] | null;
  onInsert: (link: ReplyLink) => void;
  /** 触发按钮 */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="w-115 p-4" aria-label={LINK_INSERT.title}>
        {open && (
          <LinkInsertForm
            domains={domains}
            onCancel={() => setOpen(false)}
            onInsert={(link) => {
              setOpen(false);
              onInsert(link);
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

function LinkInsertForm({
  domains,
  onCancel,
  onInsert,
}: {
  domains: readonly string[] | null;
  onCancel: () => void;
  onInsert: (link: ReplyLink) => void;
}) {
  const ids = useId();
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [tried, setTried] = useState(false);
  const liveError = linkInputError(url, domains);
  const error = liveError ?? (tried && !url.trim() ? linkMessages.invalidUrl : null);
  const blocked =
    liveError === null
      ? null
      : liveError === linkMessages.invalidUrl
        ? linkMessages.invalidUrl
        : LINK_INSERT.notWhitelisted;

  function submit() {
    setTried(true);
    const parsed = parseLinkUrl(url);
    if (!parsed || liveError) return;
    onInsert({ url: parsed.href, text: text.trim() });
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="text-14 font-semibold text-foreground">{LINK_INSERT.title}</div>
      <FormField label={LINK_INSERT.url} htmlFor={`${ids}-url`} required error={error ?? undefined}>
        <Input
          id={`${ids}-url`}
          autoFocus
          autoComplete="off"
          value={url}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${ids}-url-error` : undefined}
          onChange={(event) => setUrl(event.target.value)}
        />
      </FormField>
      <FormField label={LINK_INSERT.text} htmlFor={`${ids}-text`}>
        <Input
          id={`${ids}-text`}
          autoComplete="off"
          maxLength={200}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </FormField>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          {LINK_INSERT.cancel}
        </Button>
        <DisabledReason reason={blocked}>
          <Button type="submit" size="sm" disabled={blocked !== null}>
            {LINK_INSERT.insert}
          </Button>
        </DisabledReason>
      </div>
    </form>
  );
}
