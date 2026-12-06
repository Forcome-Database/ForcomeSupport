import type { ChannelCard, MailProvider, Store } from '@forcome/contracts';
import type { BadgeTone } from '@/components/ui/badge';
import { formatClock } from '@/lib/channel';
import {
  AMAZON_ISSUE_LINES,
  CARD_LINES,
  CHANNEL_CARDS,
  DINGTALK_ISSUE_LINES,
  GMAIL_ISSUE_LINES,
  JIJIA_ISSUE_LINES,
  ORDER_BACKFILL_LINE,
  QIYE_ISSUE_LINES,
  SHOPIFY_ISSUE_LINES,
  TRACK17_ISSUE_LINES,
  WRITE_SCOPE_LINE,
} from './p18-copy';

/*
 * 渠道卡的说明行（K20 与补充小样，待办 09；亚马逊、Shopify 为 K7 完整版，合并期第 7 片）：
 * - 亚马逊（待办 12）与 Shopify（待办 11）：写法同 Gmail，按店铺——有连接异常的店铺时，每个异常的店铺一行原因与恢复指引，
 *   再写一次去向（订单暂停同步、已批准的写动作排队），同步延迟的店铺排在后面；只有同步延迟时，每个延迟的店铺一行，其余说明行照常
 *   （「N 个店铺 · 能执行的写动作」与订单怎么同步两行）；
 *   订单回补行（待办 13）带状态标签，文字与标签由本文件的 orderBackfillLine 给出，画在 channel-cards.tsx 的 OrderBackfillRow；
 *   亚马逊卡的「订单通知队列（SQS）」一行带状态标签，不在这里（channel-cards.tsx 的 OrderQueueLine），各状态下都照写；
 * - Gmail 与 163 企业邮箱（D-28，待办 36；K7 完整版，合并期待办 09）：都正常时写该服务商的邮箱数与怎么收发；有连接异常的邮箱时，
 *   每个异常的邮箱一行原因与恢复指引（次数为实际的连续失败次数；恢复指引按服务商，只有发信异常的 sendOnly 写「发信失败」、用发信那一侧的指引），再写一次
 *   来信暂存（异常的邮箱都只是发信坏了时不写）与回复进待发队列，同步延迟的邮箱排在后面；只有同步延迟时，每个延迟的邮箱一行，其余说明行照常；
 * - 钉钉：同步延迟与连接异常时第一行换成未同步成功的说明（从没同步成功过写「尚未同步成功」），其后两行固定；
 * - 积加 ERP（待办 23，不分店铺）：连接异常时一行原因与恢复指引、一行去向（原型 jijia_card(err=True)）；同步延迟时一行未同步成功的
 *   说明，其余说明行照常；Shopify 卡另有「写权限 write_orders」行（writeScopeLine，画在订单回补行之前）；
 * - 17TRACK（待办 17，不分店铺，原型 track_card()）：已连接一行轮询方式与本月额度；同步延迟一行未同步成功的说明、一行去向，再照写
 *   已连接那一行；连接异常一行原因与恢复指引、一行去向。
 */

const EMPTY = '—';
const clockOf = (iso: string | null) => (iso ? formatClock(iso) : EMPTY);

function storeLines(kind: 'amazon' | 'shopify', stores: readonly Store[]): string[] {
  const count = stores.filter((s) => s.platform === kind).length;
  return [CHANNEL_CARDS[kind].stores(count), CHANNEL_CARDS[kind].sync];
}

const ORDER_ISSUE_LINES = { amazon: AMAZON_ISSUE_LINES, shopify: SHOPIFY_ISSUE_LINES } as const;

/** 订单渠道卡（亚马逊、Shopify）的说明行：按店铺列出异常与延迟 */
function ordersLines(
  kind: 'amazon' | 'shopify',
  card: ChannelCard,
  stores: readonly Store[],
): string[] {
  const words = ORDER_ISSUE_LINES[kind];
  const failed = card.issues.filter((issue) => issue.status === 'error');
  const delayed = card.issues
    .filter((issue) => issue.status === 'delayed')
    .map((issue) => words.delayed(issue.target, clockOf(issue.lastSuccessAt)));
  if (failed.length > 0) {
    return [
      ...failed.map((issue) =>
        words.failed(issue.target, clockOf(issue.failingSince), issue.failures),
      ),
      words.held,
      ...delayed,
    ];
  }
  return [...delayed, ...storeLines(kind, stores)];
}

const MAIL_ISSUE_LINES = { gmail: GMAIL_ISSUE_LINES, qiye163: QIYE_ISSUE_LINES } as const;

/** 邮箱卡（Gmail、163 企业邮箱）的说明行：按邮箱列出异常与延迟；邮箱数只数该服务商的 */
function mailLines(provider: MailProvider, card: ChannelCard, stores: readonly Store[]): string[] {
  const words = MAIL_ISSUE_LINES[provider];
  const mailboxCount = (platform: Store['platform']) =>
    stores
      .filter((s) => s.platform === platform)
      .reduce((n, s) => n + s.mailboxes.filter((m) => m.provider === provider).length, 0);
  const failed = card.issues.filter((issue) => issue.status === 'error');
  const delayed = card.issues
    .filter((issue) => issue.status === 'delayed')
    .map((issue) => words.delayed(issue.target, clockOf(issue.lastSuccessAt)));
  if (failed.length > 0) {
    return [
      ...failed.map((issue) =>
        (issue.sendOnly ? words.sendFailed : words.failed)(
          issue.target,
          clockOf(issue.failingSince),
          issue.failures,
        ),
      ),
      // 只有发信坏了的邮箱来信照常收取：都是这样时不写来信暂存（待办 09 验收返工）
      ...(failed.some((issue) => !issue.sendOnly) ? [words.held] : []),
      words.sendQueue,
      ...delayed,
    ];
  }
  return [
    ...delayed,
    CHANNEL_CARDS[provider].mailboxes(mailboxCount('amazon'), mailboxCount('shopify')),
    provider === 'gmail' ? CARD_LINES.gmailSync : CARD_LINES.qiyeSync,
  ];
}

function dingtalkLines(card: ChannelCard): string[] {
  if (card.status === 'delayed') {
    return [
      DINGTALK_ISSUE_LINES.delayed(clockOf(card.lastSyncAt)),
      DINGTALK_ISSUE_LINES.note,
      DINGTALK_ISSUE_LINES.tail,
    ];
  }
  if (card.status === 'error') {
    return [
      DINGTALK_ISSUE_LINES.failed(card.lastSyncAt ? formatClock(card.lastSyncAt) : null),
      DINGTALK_ISSUE_LINES.note,
      DINGTALK_ISSUE_LINES.tail,
    ];
  }
  return [...CARD_LINES.dingtalk];
}

function jijiaLines(card: ChannelCard): string[] {
  const issue = card.issues[0];
  if (card.status === 'error' && issue) {
    return [
      JIJIA_ISSUE_LINES.failed(clockOf(issue.failingSince), issue.failures),
      JIJIA_ISSUE_LINES.held,
    ];
  }
  if (card.status === 'delayed') {
    return [JIJIA_ISSUE_LINES.delayed(clockOf(card.lastSyncAt)), ...CHANNEL_CARDS.jijia.lines];
  }
  return [...CHANNEL_CARDS.jijia.lines];
}

function track17Lines(card: ChannelCard): string[] {
  const issue = card.issues[0];
  const line = CHANNEL_CARDS.track17.line(card.quota);
  if (card.status === 'error' && issue) {
    return [
      TRACK17_ISSUE_LINES.failed(clockOf(issue.failingSince), issue.failures),
      TRACK17_ISSUE_LINES.held,
    ];
  }
  if (card.status === 'delayed') {
    return [TRACK17_ISSUE_LINES.delayed(clockOf(card.lastSyncAt)), TRACK17_ISSUE_LINES.held, line];
  }
  return [line];
}

/** 一张渠道卡的说明行（按数据与连接状态写） */
export function channelCardLines(card: ChannelCard, stores: readonly Store[]): string[] {
  switch (card.kind) {
    case 'amazon':
    case 'shopify':
      return ordersLines(card.kind, card, stores);
    case 'gmail':
    case 'qiye163':
      return mailLines(card.kind, card, stores);
    case 'jijia':
      return jijiaLines(card);
    case 'track17':
      return track17Lines(card);
    case 'dingtalk':
      return dingtalkLines(card);
  }
}

/** 带标签的一行（订单回补、写权限）：左边的名字，右边的标签（文字、色调、要不要勾） */
export interface BadgeLine {
  readonly label: string;
  readonly badge: { readonly text: string; readonly tone: BadgeTone; readonly check: boolean };
}

/**
 * 亚马逊、Shopify 卡的订单回补行（K20 补充小样，待办 13，协调者 2026-10-06 决定 Q2）：只在两种情况不显示——该平台没有连接上的店铺
 * （后端只汇总连接上的店铺，这时给 null）；卡片连接异常（原型连接异常的卡没有这一行）。同步延迟照写；部分店铺未连接、卡片最差状态为
 * 未连接时也照写（上线前逐个店铺录凭据、边录边回补，正是要看进度的时候）。Shopify 只回补了 60 天（没开通 read_all_orders）
 * 的，回补完成后写「未开通 read_all_orders」
 */
export function orderBackfillLine(card: ChannelCard): BadgeLine | null {
  const backfill = card.backfill;
  if (!backfill || card.status === 'error') return null;
  const label = ORDER_BACKFILL_LINE.label(backfill.days);
  switch (backfill.state) {
    case 'not_started':
      return {
        label,
        badge: { text: ORDER_BACKFILL_LINE.notStarted, tone: 'muted', check: false },
      };
    case 'running':
      return {
        label,
        badge: { text: ORDER_BACKFILL_LINE.running(backfill.orders), tone: 'info', check: false },
      };
    case 'completed':
      return backfill.historyLimited
        ? {
            label,
            badge: { text: ORDER_BACKFILL_LINE.historyLimited, tone: 'warning', check: false },
          }
        : { label, badge: { text: ORDER_BACKFILL_LINE.completed, tone: 'success', check: true } };
  }
}

/**
 * Shopify 卡的「写权限 write_orders」行（待办 23，原型 write_scope_line()）：全部授权写「N 个店铺已授权」（绿勾），有没授权的写
 * 「forcome.mx 未授权」（黄）。后端没查成（没有 Shopify 店铺或都连不上）时为 null，不显示；卡片连接异常时也不显示（同订单回补行：
 * 连不上的店铺查不了，只数查成的会让数字看着像少授权了）
 */
export function writeScopeLine(card: ChannelCard): BadgeLine | null {
  const access = card.writeAccess;
  if (card.kind !== 'shopify' || !access || card.status === 'error') return null;
  return access.unauthorized.length === 0
    ? {
        label: WRITE_SCOPE_LINE.label,
        badge: {
          text: WRITE_SCOPE_LINE.authorized(access.authorized),
          tone: 'success',
          check: true,
        },
      }
    : {
        label: WRITE_SCOPE_LINE.label,
        badge: {
          text: WRITE_SCOPE_LINE.unauthorized(access.unauthorized),
          tone: 'warning',
          check: false,
        },
      };
}

/**
 * Gmail、163 企业邮箱卡有连接异常的邮箱、Shopify 与亚马逊卡有连接异常的店铺、积加或 17TRACK 连接异常时，卡底给「重新检测」（K7、K20 补充小样；
 * 立即重测并补拉）。
 * 只是订单通知队列拉取失败不算（Q7：只影响 SQS 那一行）
 */
export function needsRecheck(card: ChannelCard): boolean {
  return card.kind !== 'dingtalk' && card.issues.some((issue) => issue.status === 'error');
}
