import {
  mailProviders,
  orderBackfillSummary,
  SYNC_DELAY_MS,
  syncConnectionStatus,
  worstConnectionStatus,
  type AdapterMode,
  type MailProvider,
  type ChannelAlert,
  type ChannelCard,
  type ChannelIssue,
  type ConnectionStatus,
  type OrderQueue,
  type Platform,
  type ShopifyWriteAccess,
  type StoreConnection,
  type Track17QuotaView,
} from '@forcome/contracts';
import type { DbExecutor } from '../core';
import {
  connectionHealthOf,
  JIJIA_CONNECTION,
  shopifyWriteAccess,
  TRACK17_CONNECTION,
  type IntegrationClients,
} from '../integration';
import {
  orderBackfills,
  orderQueueState,
  orderSyncHealths,
  orderSyncStatus,
  type OrderBackfill,
  type OrderSyncHealth,
} from '../order';
import {
  mailboxFailure,
  mailboxHealths,
  mailboxStatus,
  type MailboxHealth,
} from './mailbox-health';

/*
 * 渠道连接状态（PRD 6.9、K20、K7、G4）：按店铺计算，渠道卡显示该渠道下最差的状态并列出异常的邮箱，店铺表「状态」列显示该店铺各连接的状态。
 * - Gmail（待办 09）与 163 企业邮箱（待办 35，D-28）：按每个进线邮箱的同步记录（mailbox-health.ts）——连续 3 次失败为连接异常、
 *   从没成功过为未连接、超过 10 分钟没同步成功为同步延迟；店铺按服务商各一个连接、取其该服务商邮箱中最差的，Gmail 卡与 163 企业邮箱卡
 *   各取该服务商全部邮箱中最差的，最近同步时间取各邮箱中最旧的一次；
 * - Shopify（待办 11）与亚马逊（待办 12）：按每个店铺的订单同步记录（order 的 orderSyncHealths，按数据源）——口径同 Gmail
 *   （订单 10 分钟为同步延迟），卡片取该平台各店铺中最差的并列出延迟与异常的店铺（按店铺名），最近同步时间取各店铺中最旧的一次；
 *   亚马逊卡另有订单通知队列（SQS）一行（order 的 orderQueueState），只影响这一行，不进卡片与店铺的状态（待办 12 Q7）；
 *   两张卡另有订单回补一行（order 的 orderBackfills，按连接上的店铺汇总：contracts 的 orderBackfillSummary，待办 13）；
 * - 钉钉卡按通讯录的同步记录（org 的 dingtalkConnection，待办 05）；
 * - 积加 ERP 卡（待办 23）按 integration 的连接状态（jijia_poll 每 5 分钟的周期调用：连续 3 次失败为连接异常、超过 10 分钟没成功为
 *   同步延迟），真实现没配置凭据为未连接；Shopify 卡另有「写权限 write_orders」一行（accessScopes，由路由检测后传入）；
 * - 17TRACK 卡（待办 17）同积加：按 tracking_poll 每 4 小时的周期调用（超过 5 小时没成功为同步延迟），另带 tracking_poll 记下的本月额度。
 * 接模拟数据（Fake）时卡头另标「模拟数据」。连接异常的渠道（钉钉除外）出全站横幅（channelAlerts），几个渠道同时异常时各一条。
 */

/** 计算连接状态用到的店铺字段 */
export interface StoreConnectionSource {
  readonly id: string;
  readonly name: string;
  readonly platform: Platform;
  readonly adapterMode: AdapterMode;
  readonly mailboxes: readonly { readonly address: string; readonly provider: MailProvider }[];
}

/**
 * 计算连接状态的时刻与同步记录：全部进线邮箱（按地址）、各平台店铺的订单同步（按平台、再按店铺 ID）、订单通知队列（亚马逊卡的 SQS 行）
 */
export interface ConnectionSnapshot {
  readonly now: Date;
  readonly mailboxes: ReadonlyMap<string, MailboxHealth>;
  readonly orders: Readonly<Record<Platform, ReadonlyMap<string, OrderSyncHealth>>>;
  readonly orderQueue: OrderQueue;
  /** 各店铺的订单回补（还没开始过的店铺没有） */
  readonly backfills: ReadonlyMap<string, OrderBackfill>;
}

export async function loadConnections(db: DbExecutor, now: Date): Promise<ConnectionSnapshot> {
  const healths = await mailboxHealths(db);
  return {
    now,
    mailboxes: new Map(healths.map((health) => [health.address, health])),
    orders: {
      shopify: await orderSyncHealths(db, 'shopify_orders'),
      amazon: await orderSyncHealths(db, 'amazon_orders'),
    },
    orderQueue: await orderQueueState(db),
    backfills: await orderBackfills(db),
  };
}

const NO_HEALTH = { lastSuccessAt: null, consecutiveFailures: 0, failingSince: null };

function healthOf(snapshot: ConnectionSnapshot, address: string) {
  return (
    snapshot.mailboxes.get(address) ?? {
      address,
      ...NO_HEALTH,
      sendFailures: 0,
      sendFailingSince: null,
    }
  );
}

/** 一个店铺的订单同步记录（按店铺的平台；还没同步过为空记录） */
function orderHealthOf(
  snapshot: ConnectionSnapshot,
  store: Pick<StoreConnectionSource, 'id' | 'platform'>,
) {
  return snapshot.orders[store.platform].get(store.id) ?? { storeId: store.id, ...NO_HEALTH };
}

/** 店铺订单连接的状态：按该平台的订单同步记录 */
function ordersStatus(store: StoreConnectionSource, snapshot: ConnectionSnapshot) {
  return orderSyncStatus(orderHealthOf(snapshot, store), snapshot.now);
}

/** 一组邮箱里最差的状态（没有邮箱为未连接） */
function mailboxesStatus(addresses: readonly string[], snapshot: ConnectionSnapshot) {
  return worstConnectionStatus(
    addresses.map((address) => mailboxStatus(healthOf(snapshot, address), snapshot.now)),
  );
}

/** 某种服务商的邮箱地址 */
function addressesOf(
  mailboxes: StoreConnectionSource['mailboxes'],
  provider: MailProvider,
): string[] {
  return mailboxes.filter((mailbox) => mailbox.provider === provider).map((m) => m.address);
}

/**
 * 店铺的连接：进线邮箱按服务商各一个（Gmail、163 企业邮箱，收件与「已发送」；店铺没有这种服务商的邮箱就没有这一个）与订单
 * （亚马逊 SP-API / Shopify Admin API）
 */
export function storeConnections(
  store: StoreConnectionSource,
  snapshot: ConnectionSnapshot,
): StoreConnection[] {
  const mailboxes = mailProviders.flatMap((provider): StoreConnection[] => {
    const addresses = addressesOf(store.mailboxes, provider);
    return addresses.length === 0
      ? []
      : [{ kind: provider, status: mailboxesStatus(addresses, snapshot) }];
  });
  return [...mailboxes, { kind: 'orders', status: ordersStatus(store, snapshot) }];
}

/**
 * 订单渠道卡（亚马逊、Shopify）：该平台各店铺的订单同步（按店铺名列出延迟与异常的店铺，最近同步取最旧的一次）；
 * 亚马逊卡另带订单通知队列（SQS）
 */
function ordersCard(
  kind: Platform,
  stores: readonly StoreConnectionSource[],
  snapshot: ConnectionSnapshot,
): ChannelCard {
  const issues: ChannelIssue[] = [];
  let oldest: Date | null = null;
  for (const store of [...stores].sort((a, b) => a.name.localeCompare(b.name))) {
    const health = orderHealthOf(snapshot, store);
    if (health.lastSuccessAt && (!oldest || health.lastSuccessAt < oldest)) {
      oldest = health.lastSuccessAt;
    }
    const status = orderSyncStatus(health, snapshot.now);
    if (status === 'delayed' || status === 'error') {
      issues.push({
        target: store.name,
        status,
        lastSuccessAt: health.lastSuccessAt?.toISOString() ?? null,
        failingSince: health.failingSince?.toISOString() ?? null,
        failures: health.consecutiveFailures,
      });
    }
  }
  return {
    kind,
    status: worstConnectionStatus(stores.map((store) => ordersStatus(store, snapshot))),
    simulated: stores.some((store) => store.adapterMode === 'fake'),
    lastSyncAt: oldest?.toISOString() ?? null,
    issues,
    queue: kind === 'amazon' ? snapshot.orderQueue : null,
    writeAccess: null,
    quota: null,
    backfill: orderBackfillSummary(
      stores.map((store) => ({
        status: ordersStatus(store, snapshot),
        backfill: snapshot.backfills.get(store.id) ?? null,
      })),
    ),
  };
}

/** 邮箱卡（Gmail、163 企业邮箱）：全部店铺里该服务商的进线邮箱 */
function mailboxCard(
  provider: MailProvider,
  stores: readonly StoreConnectionSource[],
  snapshot: ConnectionSnapshot,
): ChannelCard {
  const addresses = [
    ...new Set(stores.flatMap((store) => addressesOf(store.mailboxes, provider))),
  ].sort();
  // 「模拟数据」看有这种邮箱的店铺；一个都还没有时看全部店铺（开发测试环境整体接的是 Fake）
  const owners = stores.filter((store) => addressesOf(store.mailboxes, provider).length > 0);
  const issues: ChannelIssue[] = [];
  let oldest: Date | null = null;
  for (const address of addresses) {
    const health = healthOf(snapshot, address);
    if (health.lastSuccessAt && (!oldest || health.lastSuccessAt < oldest)) {
      oldest = health.lastSuccessAt;
    }
    const status = mailboxStatus(health, snapshot.now);
    if (status === 'delayed' || status === 'error') {
      // 收、发各记连续失败（待办 09 验收返工）：只有发信一侧满 3 次的写发信那一串、标 sendOnly（卡上写发信那一侧的恢复指引）
      const failure = mailboxFailure(health);
      issues.push({
        target: address,
        status,
        lastSuccessAt: health.lastSuccessAt?.toISOString() ?? null,
        failingSince: failure.failingSince?.toISOString() ?? null,
        failures: failure.failures,
        ...(status === 'error' && failure.sendOnly ? { sendOnly: true } : {}),
      });
    }
  }
  return {
    kind: provider,
    status: mailboxesStatus(addresses, snapshot),
    simulated: (owners.length > 0 ? owners : stores).some((store) => store.adapterMode === 'fake'),
    lastSyncAt: oldest?.toISOString() ?? null,
    issues,
    queue: null,
    backfill: null,
    writeAccess: null,
    quota: null,
  };
}

/** 钉钉卡：实现（CLIENT_MODE_DINGTALK）与通讯录同步的状态 */
export interface DingtalkCardSource {
  readonly mode: AdapterMode;
  readonly status: ConnectionStatus;
  readonly lastSyncAt: Date | null;
}

/** 积加 ERP、17TRACK 的连接（卡片与横幅）：integration 的连接状态与运行配置 */
export interface GlobalConnectionSource {
  readonly mode: AdapterMode;
  /** 真实现配了凭据（Fake 算配了） */
  readonly configured: boolean;
  /** 渠道卡的四态（同其他渠道：从没成功过为未连接、连续 3 次失败为连接异常、超过 10 分钟没成功为同步延迟） */
  readonly status: ConnectionStatus;
  readonly lastSuccessAt: Date | null;
  readonly failingSince: Date | null;
  readonly failures: number;
  /** 17TRACK：tracking_poll 记下的本月额度（还没查到过为 null）；积加为 null */
  readonly quota: Track17QuotaView | null;
}
export type JijiaConnectionSource = GlobalConnectionSource;
export type Track17ConnectionSource = GlobalConnectionSource;

async function loadGlobalConnection(
  db: DbExecutor,
  clients: IntegrationClients,
  platform: 'jijia' | 'track17',
  now: Date,
): Promise<GlobalConnectionSource> {
  const health = await connectionHealthOf(
    db,
    platform === 'jijia' ? JIJIA_CONNECTION : TRACK17_CONNECTION,
  );
  const configured = clients.configured(platform);
  return {
    mode: clients.globalMode(platform),
    configured,
    status: configured
      ? syncConnectionStatus(
          {
            lastSuccessAt: health?.lastSuccessAt ?? null,
            consecutiveFailures: health?.consecutiveFailures ?? 0,
          },
          SYNC_DELAY_MS[platform],
          now,
        )
      : 'not_connected',
    lastSuccessAt: health?.lastSuccessAt ?? null,
    failingSince: health?.failingSince ?? null,
    failures: health?.consecutiveFailures ?? 0,
    quota:
      platform === 'track17' && health?.quota
        ? { used: health.quota.used, total: health.quota.total }
        : null,
  };
}

export function loadJijiaConnection(
  db: DbExecutor,
  clients: IntegrationClients,
  now: Date,
): Promise<JijiaConnectionSource> {
  return loadGlobalConnection(db, clients, 'jijia', now);
}

/** 17TRACK 的连接（卡片与横幅，待办 17） */
export function loadTrack17Connection(
  db: DbExecutor,
  clients: IntegrationClients,
  now: Date,
): Promise<Track17ConnectionSource> {
  return loadGlobalConnection(db, clients, 'track17', now);
}

/** 积加卡、店铺表与横幅里列出的名字（K7「积加 ERP」） */
export const JIJIA_TARGET = '积加 ERP';
/** 17TRACK 卡与横幅里列出的名字（K7「17TRACK」） */
export const TRACK17_TARGET = '17TRACK';

/**
 * 积加 ERP、17TRACK 卡：不分店铺，一行连接状态；异常与延迟时 issues 带一条（「10:05 起连续 3 次调用失败」）；17TRACK 另带本月额度
 */
function globalCard(kind: 'jijia' | 'track17', source: GlobalConnectionSource): ChannelCard {
  const status = source.status;
  const failing = status === 'error' || status === 'delayed';
  return {
    kind,
    status,
    simulated: source.mode === 'fake',
    lastSyncAt: source.lastSuccessAt?.toISOString() ?? null,
    issues: failing
      ? [
          {
            target: kind === 'jijia' ? JIJIA_TARGET : TRACK17_TARGET,
            status,
            lastSuccessAt: source.lastSuccessAt?.toISOString() ?? null,
            failingSince: source.failingSince?.toISOString() ?? null,
            failures: source.failures,
          },
        ]
      : [],
    queue: null,
    backfill: null,
    writeAccess: null,
    quota: kind === 'track17' ? source.quota : null,
  };
}

/** 查写权限要的店铺字段 */
export interface WriteAccessStore {
  readonly id: string;
  readonly name: string;
  readonly platform: Platform;
  readonly platformId: string | null;
  readonly adapterMode: AdapterMode;
}

/**
 * P18 Shopify 卡「写权限 write_orders」行（规格 6.2）：逐个 Shopify 店铺查 write_orders（integration 进程内缓存 10 分钟，
 * 「测试连接」refresh 强制重查）。查不成的店铺（连不上，结果 null）不计入，那一家的连接问题由连接状态行报；
 * 没有 Shopify 店铺或一家都查不成时为 null（前端不显示这一行）。未授权的按店铺名排序
 */
export async function shopifyWriteSummary(
  clients: IntegrationClients,
  stores: readonly WriteAccessStore[],
  now: Date,
  options: { readonly refresh?: boolean } = {},
): Promise<ShopifyWriteAccess | null> {
  let authorized = 0;
  const unauthorized: string[] = [];
  let checked = 0;
  for (const store of stores) {
    if (store.platform !== 'shopify') continue;
    const granted = await shopifyWriteAccess(
      clients,
      {
        id: store.id,
        adapterMode: store.adapterMode,
        ...(store.platformId ? { platformId: store.platformId } : {}),
      },
      now,
      options,
    );
    if (granted === null) continue;
    checked += 1;
    if (granted) authorized += 1;
    else unauthorized.push(store.name);
  }
  if (checked === 0) return null;
  return { authorized, unauthorized: unauthorized.sort((a, b) => a.localeCompare(b)) };
}

/** 渠道卡的另几样来源：积加 ERP 与 17TRACK 的连接、Shopify 店铺的 write_orders 检测（没有 Shopify 店铺或都检测不到为 null） */
export interface ChannelCardExtras {
  readonly jijia: JijiaConnectionSource;
  readonly track17: Track17ConnectionSource;
  readonly shopifyWriteAccess: ShopifyWriteAccess | null;
}

/**
 * 渠道卡（原型 Settings p18_channels() 的顺序）：亚马逊 SP-API、Shopify Admin API（订单，按平台的店铺；Shopify 另有写权限）、
 * Gmail 与 163 企业邮箱（全部店铺里该服务商的邮箱，D-28）、积加 ERP（待办 23）、17TRACK（待办 17）、钉钉（全局客户端，按通讯录的同步记录）。
 * 易仓海外仓是前端的虚线卡，取积加卡的同步时间与测试连接
 */
export function channelCards(
  stores: readonly StoreConnectionSource[],
  snapshot: ConnectionSnapshot,
  dingtalk: DingtalkCardSource,
  extras: ChannelCardExtras,
): ChannelCard[] {
  return [
    ordersCard(
      'amazon',
      stores.filter((s) => s.platform === 'amazon'),
      snapshot,
    ),
    {
      ...ordersCard(
        'shopify',
        stores.filter((s) => s.platform === 'shopify'),
        snapshot,
      ),
      writeAccess: extras.shopifyWriteAccess,
    },
    mailboxCard('gmail', stores, snapshot),
    mailboxCard('qiye163', stores, snapshot),
    globalCard('jijia', extras.jijia),
    globalCard('track17', extras.track17),
    {
      kind: 'dingtalk',
      status: dingtalk.status,
      simulated: dingtalk.mode === 'fake',
      lastSyncAt: dingtalk.lastSyncAt?.toISOString() ?? null,
      issues: [],
      queue: null,
      backfill: null,
      writeAccess: null,
      quota: null,
    },
  ];
}

/** 一串连续失败里最早的开始（没记下的取此刻） */
function earliestFailure(
  healths: readonly { readonly failingSince: Date | null }[],
  now: Date,
): string {
  return healths
    .map((health) => health.failingSince ?? now)
    .reduce((earliest, at) => (at < earliest ? at : earliest))
    .toISOString();
}

/**
 * 全站横幅（G4）：连接异常的渠道，钉钉除外（6.9）。Gmail 与 163 企业邮箱——该服务商任一进线邮箱连接异常就出，列出这些邮箱（各一条），
 * 这些邮箱全都只是发信坏了时带 sendOnly（「发信中断，回复暂存待发队列」，待办 09 验收返工，协调者 2026-12-05）；亚马逊（待办 12）与 Shopify
 * （待办 11）——该平台任一店铺的订单同步连接异常就出，列出这些店铺。时刻取其中最早的一串连续失败的开始；几个渠道都异常时各一条，
 * 顺序 Gmail → 163 企业邮箱 → 亚马逊 → Shopify → 积加（contracts 的 channelAlertKinds；协调者 2026-10-06 决定，PRD G4 v2.37；
 * 积加为待办 23，K7）→ 17TRACK（待办 17，K7）。积加、17TRACK 连接异常时各出一条，时刻取这一串连续失败的开始。订单通知队列（SQS）
 * 不出横幅
 */
export function channelAlerts(
  stores: readonly Pick<StoreConnectionSource, 'id' | 'name' | 'platform'>[],
  snapshot: ConnectionSnapshot,
  globals: {
    readonly jijia: JijiaConnectionSource;
    readonly track17: Track17ConnectionSource;
  },
): ChannelAlert[] {
  const alerts: ChannelAlert[] = [];
  for (const provider of mailProviders) {
    const failingMailboxes = [...snapshot.mailboxes.values()]
      .filter(
        (health) => health.provider === provider && mailboxStatus(health, snapshot.now) === 'error',
      )
      .sort((a, b) => a.address.localeCompare(b.address));
    if (failingMailboxes.length > 0) {
      const failures = failingMailboxes.map(mailboxFailure);
      alerts.push({
        kind: provider,
        targets: failingMailboxes.map((health) => health.address),
        since: earliestFailure(failures, snapshot.now),
        // 全都只是发信坏了才写「发信中断」；有一个收信坏了出原来那条（正文已写回复进待发队列）
        ...(failures.every((failure) => failure.sendOnly) ? { sendOnly: true } : {}),
      });
    }
  }
  for (const platform of ['amazon', 'shopify'] as const) {
    const failingStores = stores
      .filter((store) => store.platform === platform)
      .map((store) => ({ store, health: orderHealthOf(snapshot, store) }))
      .filter(({ health }) => orderSyncStatus(health, snapshot.now) === 'error')
      .sort((a, b) => a.store.name.localeCompare(b.store.name));
    if (failingStores.length > 0) {
      alerts.push({
        kind: platform,
        targets: failingStores.map(({ store }) => store.name),
        since: earliestFailure(
          failingStores.map(({ health }) => health),
          snapshot.now,
        ),
      });
    }
  }
  if (globals.jijia.status === 'error') {
    alerts.push({
      kind: 'jijia',
      targets: [JIJIA_TARGET],
      since: earliestFailure([globals.jijia], snapshot.now),
    });
  }
  if (globals.track17.status === 'error') {
    alerts.push({
      kind: 'track17',
      targets: [TRACK17_TARGET],
      since: earliestFailure([globals.track17], snapshot.now),
    });
  }
  return alerts;
}
