import {
  attachmentKindLabels,
  formatAttachmentSize,
  replyTypeLabels,
  type MessageAttachment,
  type TicketMessage,
} from '@forcome/contracts';
import { Eye, File, Image, Send } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { attachmentUrl } from '@/lib/api';
import { avatarText } from '@/lib/avatar';
import { cn } from '@/lib/utils';
import { ATTACHMENT, REPLY_CARD } from '@/pages/inbox/ops-copy';
import { OUTBOUND } from './p05-copy';
import { bubbleClass, MessageAvatar, MessageCard } from './ticket-timeline';

/*
 * 收件箱消息区与 P05 时间线共用的两块（合并期待办 14；PRD P01「我方回复卡」、I24 ③，D-31 ⑤）：
 * - 我方回复卡：经本系统发出的写「发送人 · 经〈进线邮箱〉· 时刻 · 回复类型」（例「陈晨 经 amz-direct@forcome.com · 10:22 · 进展回复」），
 *   头像为成员的渐变头像；系统替人发的（没有发送人）发送人写「我方」。系统外发出的（有人直接在店铺邮箱里回）发送人写邮箱地址、
 *   灰色发送图标头像，带灰色小标「系统外回复」，没有回复类型。旧数据没有回复卡信息的照第一期写「我方 · 发件邮箱」。
 * - 来信附件条：正文下方，每个附件一块（缩略图标 · 文件名 · 「照片 · 1.2 MB」），悬停看原文件名（协调者 ⑤）；白名单内的图片、视频
 *   点开在新标签页预览，其余点了下载（下载接口按工单的店铺范围鉴权，服务端决定内联还是下载）。
 */

const KIND_ICON = { photo: Image, video: Eye, file: File } as const;

/** 附件一块（原型 attach_tile()）：32 × 26 的缩略图标 · 文件名（12 / 600）· 「种类 · 大小」（11） */
function AttachmentTile({
  number,
  messageId,
  attachment,
}: {
  number: string;
  messageId: string;
  attachment: MessageAttachment;
}) {
  const Icon = KIND_ICON[attachment.kind];
  const preview = attachment.previewable;
  return (
    <a
      href={attachmentUrl(number, messageId, attachment.position, preview)}
      {...(preview
        ? { target: '_blank', rel: 'noopener noreferrer' }
        : { download: attachment.filename })}
      title={attachment.filename}
      aria-label={
        preview ? ATTACHMENT.preview(attachment.filename) : ATTACHMENT.download(attachment.filename)
      }
      className="inline-flex max-w-full min-w-0 items-center gap-2 rounded-md border bg-card py-1 pr-2.5 pl-1 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      data-testid="attachment"
    >
      <span className="flex h-6.5 w-8 shrink-0 items-center justify-center rounded-sm border bg-muted">
        <Icon aria-hidden className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-12 leading-normal font-semibold text-foreground">
          {attachment.filename}
        </span>
        <span className="text-11 leading-normal whitespace-nowrap text-muted-foreground">
          {ATTACHMENT.meta(
            attachmentKindLabels[attachment.kind],
            formatAttachmentSize(attachment.size),
          )}
        </span>
      </span>
    </a>
  );
}

/** 来信附件条（原型 attach_strip()）：放在来信正文下方，换行排列、间距 6、上边距 8；没有附件不出 */
export function AttachmentStrip({ number, message }: { number: string; message: TicketMessage }) {
  if (message.attachments.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5 whitespace-normal" data-testid="attachments">
      {message.attachments.map((attachment) => (
        <AttachmentTile
          key={attachment.position}
          number={number}
          messageId={message.id}
          attachment={attachment}
        />
      ))}
    </div>
  );
}

/** 我方回复的气泡：浅主色底 */
function OutBubble({ body }: { body: string }) {
  return (
    <div
      className={cn(
        bubbleClass,
        'border-primary-line bg-message-out py-2.25 text-foreground shadow-xs',
      )}
    >
      {body}
    </div>
  );
}

function SendAvatar() {
  return (
    <MessageAvatar tone="grey">
      <Send className="size-3.25 text-ink-2" strokeWidth={2} />
    </MessageAvatar>
  );
}

/**
 * 我方回复卡（不含自动回复）。at 是卡头的时刻（收件箱「09-10 10:22」、P05 时间线「10:22」）；viaAmazon 只用于没有回复卡信息的旧数据
 */
export function OurReplyCard({
  message,
  at,
  viaAmazon,
  testId,
}: {
  message: TicketMessage;
  at: string;
  viaAmazon: boolean;
  testId: string;
}) {
  const reply = message.reply;
  if (!reply) {
    return (
      <MessageCard
        testId={testId}
        avatar={<SendAvatar />}
        name={<span className="text-13 font-semibold text-foreground">{OUTBOUND.sender}</span>}
        meta={[message.from.address, ...(viaAmazon ? [OUTBOUND.viaAmazon] : []), at].join(' · ')}
        bubble={<OutBubble body={message.body} />}
      />
    );
  }
  if (reply.outside) {
    return (
      <MessageCard
        testId={testId}
        avatar={<SendAvatar />}
        name={<span className="text-13 font-semibold text-foreground">{message.from.address}</span>}
        meta={at}
        extra={<Badge tone="muted">{REPLY_CARD.outside}</Badge>}
        bubble={<OutBubble body={message.body} />}
      />
    );
  }
  const sender = reply.sender?.name ?? null;
  return (
    <MessageCard
      testId={testId}
      avatar={
        sender ? <MessageAvatar tone="member">{avatarText(sender)}</MessageAvatar> : <SendAvatar />
      }
      name={
        <span className="text-13 font-semibold text-foreground">{sender ?? OUTBOUND.sender}</span>
      }
      meta={[
        REPLY_CARD.via(message.from.address),
        at,
        ...(reply.replyType ? [replyTypeLabels[reply.replyType]] : []),
      ].join(' · ')}
      bubble={<OutBubble body={message.body} />}
    />
  );
}
