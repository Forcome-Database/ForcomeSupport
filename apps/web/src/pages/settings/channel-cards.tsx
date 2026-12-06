import {
  connectionStatusLabels,
  ORDER_QUEUE_NAME,
  type ChannelCard,
  type ConnectionStatus,
  type ConnectionTestKind,
  type ConnectionTestResult,
  type OrderQueue,
  type Store,
} from '@forcome/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Box,
  Check,
  Inbox,
  Link2,
  MessageSquare,
  RefreshCw,
  Store as StoreIcon,
  Truck,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { IconTile, type IconTileTone } from '@/components/icon-tile';
import { InfoTip } from '@/components/info-tip';
import { SectionLabel } from '@/components/section-label';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { api, ApiRequestError } from '@/lib/api';
import { CHANNEL_QUERY_KEY, formatClock } from '@/lib/channel';
import { dismissToast, showError, showSuccess } from '@/lib/notify';
import { cn } from '@/lib/utils';
import {
  channelCardLines,
  needsRecheck,
  orderBackfillLine,
  writeScopeLine,
  type BadgeLine,
} from './channel-card-lines';
import {
  A11Y,
  CHANNEL_CARDS,
  CHANNEL_SECTION,
  CONNECTION_TEST,
  GMAIL_ISSUE_LINES,
  LAST_SYNC,
  NOT_AUTHORIZED,
  ORDER_QUEUE_LINE,
  RULE_CARD_STATE,
  SIMULATED,
  YICANG_CARD,
} from './p18-copy';

/*
 * P18 渠道卡（K20 与补充小样；原型 Settings p18_channels()，第一期卡片的做法见 build_settings 的 *_card_p1()）：3 列网格，间距 10。
 * 亚马逊 SP-API、Shopify Admin API、Gmail、163 企业邮箱（D-28，待办 36；结构同 Gmail 卡）、积加 ERP（待办 23）、钉钉六张卡头写
 * 连接状态（接模拟数据时前面另标「模拟数据」），有同步记录时副标题写「最近同步 hh:mm」，未连接写「尚未授权」；说明行按连接状态写
 * （channel-card-lines.ts）；亚马逊卡另有「订单通知队列（SQS）」一行带状态标签（原型 sqs_line()，待办 12 Q7，各状态下都照写）；
 * 卡头都有「测试连接」，有连接异常的邮箱、店铺或积加连接异常时卡底另有「重新检测」（同一个测试，K7，待办 09、11、12、23）。
 * 亚马逊卡（SQS 行之后）与 Shopify 卡（写权限行之后）另有订单回补行（原型 backfill_line()，待办 13 Q2）；Shopify 卡在店铺行之后有
 * 「写权限 write_orders」行（原型 write_scope_line()，待办 23）。最后是易仓海外仓的虚线卡（不直连，经积加：同步时间取积加卡、
 * 「测试连接」测积加，待办 23）。17TRACK 卡随第 17 张排在积加之后、钉钉之前。
 */

/** 连接状态 → 徽标色调（原型 STATE_TONE 的渠道连接一组） */
export const connectionTones = {
  connected: 'success',
  delayed: 'warning',
  error: 'danger',
  not_connected: 'muted',
} as const satisfies Record<ConnectionStatus, BadgeTone>;

export function ConnectionBadge({ status, prefix }: { status: ConnectionStatus; prefix?: string }) {
  return (
    <Badge tone={connectionTones[status]} dot>
      {prefix ? `${prefix} ${connectionStatusLabels[status]}` : connectionStatusLabels[status]}
    </Badge>
  );
}

/** 卡片底色跟最差的状态（原型 card(tone)）：同步延迟浅黄、连接异常浅红 */
const statusCard: Record<ConnectionStatus, string> = {
  connected: '',
  delayed: 'border-warning-line bg-warning-card',
  error: 'border-destructive-line bg-destructive-card',
  not_connected: '',
};

const CARD_ICONS: Record<ChannelCard['kind'], LucideIcon> = {
  amazon: StoreIcon,
  shopify: StoreIcon,
  gmail: MessageSquare,
  qiye163: Inbox,
  jijia: Link2,
  track17: Truck,
  dingtalk: Users,
};

/** 测试成功浮层的说明（测过几个邮箱或店铺；17TRACK 带本月额度） */
function connectionOkWords(kind: ConnectionTestKind, result: ConnectionTestResult): string {
  const targets = result.targets.length;
  switch (kind) {
    case 'gmail':
      return CONNECTION_TEST.ok.gmail(targets);
    case 'qiye163':
      return CONNECTION_TEST.ok.qiye163(targets);
    case 'shopify':
      return CONNECTION_TEST.ok.shopify(targets);
    case 'amazon':
      return CONNECTION_TEST.ok.amazon(targets);
    case 'jijia':
      return CONNECTION_TEST.ok.jijia;
    case 'track17':
      return result.quota
        ? CONNECTION_TEST.ok.track17(result.quota)
        : CONNECTION_TEST.ok.track17Reachable;
    case 'dingtalk':
      return CONNECTION_TEST.ok.dingtalk;
  }
}

/**
 * 测试失败浮层的说明：写怎么查。亚马逊按访问不了的第一个（店铺在前、订单通知队列在后）：只有队列访问不了时写 AWS 的，否则写 SP-API 的
 */
function connectionFailedWords(kind: ConnectionTestKind, message: string): string {
  if (kind === 'amazon' && message.startsWith(ORDER_QUEUE_NAME)) {
    return CONNECTION_TEST.failedDescription.amazonQueue;
  }
  return CONNECTION_TEST.failedDescription[kind];
}

/**
 * 「测试连接」（K20，待办 09 Q4）：测试中按钮置灰转圈；全部可访问时成功浮层，访问不了时失败浮层写哪个访问不了与怎么查；
 * 网络等其他失败给「立即重试」。Shopify 有店铺没授权 write_orders 时成功浮层换成「连接正常 · forcome.mx 未授权 write_orders」+ 原因
 * （待办 23，PRD P18「操作」）。测试不改连接状态，测完把渠道卡与横幅重取一次（Gmail 测完会立即同步；Shopify 写权限随之刷新）
 */
function useConnectionTest(kind: ConnectionTestKind) {
  const queryClient = useQueryClient();
  const toastId = `connection-test-${kind}`;
  const mutation = useMutation({
    mutationFn: () => api.testConnection(kind),
    onSuccess: (result) => {
      dismissToast(toastId);
      const unauthorized = result.writeUnauthorized ?? [];
      showSuccess(
        unauthorized.length > 0
          ? {
              title: CONNECTION_TEST.writeUnauthorized.title(unauthorized),
              description: CONNECTION_TEST.writeUnauthorized.description,
            }
          : {
              title: CONNECTION_TEST.okTitle,
              description: connectionOkWords(kind, result),
            },
      );
    },
    onError: (error) => {
      if (error instanceof ApiRequestError && error.code === 'connection_test_failed') {
        showError({
          id: toastId,
          action: CONNECTION_TEST.failedAction,
          error,
          description: connectionFailedWords(kind, error.message),
        });
        return;
      }
      showError({
        id: toastId,
        action: CONNECTION_TEST.failedAction,
        error,
        retry: () => mutation.mutateAsync(),
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: CHANNEL_QUERY_KEY }),
  });
  return mutation;
}

type ConnectionTest = ReturnType<typeof useConnectionTest>;

/** 卡头右上的「测试连接」（原型 btn('测试连接', 'link', 'sm')） */
function TestConnectionButton({ test }: { test: ConnectionTest }) {
  return (
    <Button variant="text-link" size="text" loading={test.isPending} onClick={() => test.mutate()}>
      {CONNECTION_TEST.button}
    </Button>
  );
}

function subtitle(card: ChannelCard): string | null {
  if (card.lastSyncAt) return LAST_SYNC(formatClock(card.lastSyncAt));
  return card.status === 'not_connected' ? NOT_AUTHORIZED : null;
}

function CardHead({
  icon,
  tone,
  name,
  sub,
  right,
  muted = false,
}: {
  icon: LucideIcon;
  tone: IconTileTone;
  name: string;
  sub: string | null;
  right: ReactNode;
  muted?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="flex shrink-0 items-center gap-2.5">
        <IconTile icon={icon} tone={tone} />
        <div className="flex flex-col">
          <div
            className={cn(
              'text-14 font-semibold whitespace-nowrap',
              muted ? 'text-ink-2' : 'text-foreground',
            )}
          >
            {name}
          </div>
          {sub && <div className="text-11 whitespace-nowrap text-subtle-foreground">{sub}</div>}
        </div>
      </div>
      {/* 卡头右侧标签多时（开发测试环境另有「模拟数据」）一行放不下：标签折到下一行，卡名照原型完整显示 */}
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">{right}</div>
    </div>
  );
}

function ConnectedCard({
  card,
  stores,
  test,
}: {
  card: ChannelCard;
  stores: readonly Store[];
  test: ConnectionTest;
}) {
  const icon = CARD_ICONS[card.kind];
  return (
    <Card
      data-testid={`channel-card-${card.kind}`}
      className={cn('h-full gap-2 px-3.5 py-2.5', statusCard[card.status])}
    >
      <CardHead
        icon={icon}
        tone={connectionTones[card.status]}
        name={CHANNEL_CARDS[card.kind].name}
        sub={subtitle(card)}
        right={
          <>
            {card.simulated && <Badge tone="info">{SIMULATED}</Badge>}
            <ConnectionBadge status={card.status} />
            <TestConnectionButton test={test} />
          </>
        }
      />
      <div data-testid="channel-card-lines" className="flex flex-col gap-0.5">
        {channelCardLines(card, stores).map((line) => (
          <div key={line} className="text-12 text-muted-foreground">
            {line}
          </div>
        ))}
        {card.queue && <OrderQueueLine queue={card.queue} />}
        <BadgeRow testId="write-scope-line" line={writeScopeLine(card)} />
        <BadgeRow testId="order-backfill-line" line={orderBackfillLine(card)} />
      </div>
      {needsRecheck(card) && (
        <div className="mt-auto flex items-center gap-1.5">
          <Button size="sm" loading={test.isPending} onClick={() => test.mutate()}>
            <RefreshCw />
            {GMAIL_ISSUE_LINES.recheck}
          </Button>
        </div>
      )}
    </Card>
  );
}

/** 订单通知队列（SQS）的标签：文字与色调（原型 sqs_line()：正常 0 绿、有积压黄；积压黄；拉取失败红；未连接灰） */
function orderQueueBadge(queue: OrderQueue): { text: string; tone: BadgeTone } {
  switch (queue.status) {
    case 'normal':
      return {
        text: ORDER_QUEUE_LINE.normal(queue.backlog ?? 0),
        tone: queue.backlog ? 'warning' : 'success',
      };
    case 'backlog':
      return { text: ORDER_QUEUE_LINE.backlog(queue.backlog ?? 0), tone: 'warning' };
    case 'failed':
      return { text: ORDER_QUEUE_LINE.failed, tone: 'danger' };
    case 'not_connected':
      return { text: ORDER_QUEUE_LINE.notConnected, tone: 'muted' };
  }
}

/** 亚马逊卡的「订单通知队列（SQS）」一行（K20、待办 12 Q7）：只影响这一行，不改卡片状态 */
function OrderQueueLine({ queue }: { queue: OrderQueue }) {
  const badge = orderQueueBadge(queue);
  return (
    <div data-testid="order-queue-line" className="flex items-center gap-1.5">
      <span className="text-12 whitespace-nowrap text-muted-foreground">
        {ORDER_QUEUE_LINE.label}
      </span>
      <Badge tone={badge.tone} dot>
        {badge.text}
      </Badge>
    </div>
  );
}

/**
 * 带标签的一行：亚马逊、Shopify 卡的订单回补行（K20 补充小样，待办 13 Q2；原型 backfill_line()：已完成带勾，其余不带圆点）与
 * Shopify 卡的写权限行（原型 write_scope_line()：已授权带勾，待办 23）
 */
function BadgeRow({ testId, line }: { testId: string; line: BadgeLine | null }) {
  if (!line) return null;
  return (
    <div data-testid={testId} className="flex items-center gap-1.5">
      <span className="text-12 whitespace-nowrap text-muted-foreground">{line.label}</span>
      <Badge tone={line.badge.tone}>
        {line.badge.check && <Check aria-hidden className="size-3" strokeWidth={2} />}
        {line.badge.text}
      </Badge>
    </div>
  );
}

/** 渠道卡带上自己的「测试连接」 */
function TestableCard({
  kind,
  card,
  stores,
}: {
  kind: ConnectionTestKind;
  card: ChannelCard;
  stores: readonly Store[];
}) {
  const test = useConnectionTest(kind);
  return <ConnectedCard card={card} stores={stores} test={test} />;
}

/**
 * 易仓海外仓（原型 p18_channels() 的虚线卡，待办 23）：不直连，经积加——副标题取积加卡的（「最近同步 10:16 · 经积加」），右上
 * 「经积加对接」与「测试连接」（测积加）；没有连接状态
 */
function YicangCard({ jijia }: { jijia: ChannelCard }) {
  const test = useConnectionTest('jijia');
  const sub = subtitle(jijia);
  return (
    <div
      data-testid="channel-card-yicang"
      className="flex flex-col gap-2 rounded-md border border-dashed border-input bg-muted px-3.5 py-2.5"
    >
      <CardHead
        icon={Box}
        tone="muted"
        name={YICANG_CARD.name}
        sub={sub ? YICANG_CARD.subtitle(sub) : null}
        muted
        right={
          <>
            <Badge tone="neutral">{YICANG_CARD.badge}</Badge>
            <TestConnectionButton test={test} />
          </>
        }
      />
      <div className="text-12 text-muted-foreground">{YICANG_CARD.description}</div>
    </div>
  );
}

export function ChannelCards({
  channels,
  stores,
}: {
  channels: readonly ChannelCard[];
  stores: readonly Store[];
}) {
  const jijia = channels.find((card) => card.kind === 'jijia');
  return (
    <section aria-label={A11Y.channelsRegion} className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2.5">
        <SectionLabel>{CHANNEL_SECTION.label}</SectionLabel>
        <InfoTip label={CHANNEL_SECTION.ruleLabel} tip={RULE_CARD_STATE} />
      </div>
      <div className="grid grid-cols-3 items-stretch gap-2.5">
        {channels.map((card) => (
          // 每张卡都有「测试连接」（K20，待办 09、11、12、36、23）：渠道卡的种类就是测试连接的种类
          <TestableCard key={card.kind} kind={card.kind} card={card} stores={stores} />
        ))}
        {jijia && <YicangCard jijia={jijia} />}
      </div>
    </section>
  );
}
