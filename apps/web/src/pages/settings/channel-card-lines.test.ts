import type { ChannelCard, ChannelIssue, Store } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import {
  channelCardLines,
  needsRecheck,
  orderBackfillLine,
  writeScopeLine,
} from './channel-card-lines';

/*
 * 渠道卡的说明行（K20 补充小样，待办 09）：Gmail 卡已连接、同步延迟、连接异常、几个邮箱同时异常又有延迟；钉钉卡同步延迟、
 * 连接异常、从没同步成功过。时刻按北京时间写「时:分」。画面上的布局另由 e2e（channel-status.spec.ts）与截图覆盖。
 * Gmail 与 163 企业邮箱卡为发信上线后的 K7 完整版（合并期待办 09）：已连接写怎么收发，连接异常另写回复进待发队列。
 */

const store = (
  platform: Store['platform'],
  mailboxes: string[],
  provider: Store['mailboxes'][number]['provider'] = 'gmail',
): Store => ({
  id: crypto.randomUUID(),
  name: mailboxes[0] ?? '',
  platform,
  sites: ['US'],
  defaultSite: 'US',
  mailboxes: mailboxes.map((address) => ({
    address,
    provider,
    imapHost: provider === 'qiye163' ? 'imap.qiye.163.com' : null,
    imapPort: provider === 'qiye163' ? 993 : null,
    smtpHost: provider === 'qiye163' ? 'smtp.qiye.163.com' : null,
    smtpPort: provider === 'qiye163' ? 465 : null,
    authCodeSaved: provider === 'qiye163',
  })),
  platformId: 'x',
  signature: null,
  overrides: [],
  adapterMode: 'fake',
  connections: [],
  version: 1,
  updatedAt: '2026-09-11T02:00:00.000Z',
  updatedBy: null,
});
const STORES = [
  store('amazon', ['amz-direct@forcome.com']),
  store('amazon', ['amz-auto@forcome.com']),
  store('shopify', ['support@forcome.com']),
  store('shopify', ['support@forcome.mx']),
];

const card = (overrides: Partial<ChannelCard>): ChannelCard => ({
  kind: 'gmail',
  status: 'connected',
  simulated: false,
  lastSyncAt: '2026-09-11T02:18:00.000Z',
  issues: [],
  queue: null,
  backfill: null,
  writeAccess: null,
  quota: null,
  ...overrides,
});

const issue = (overrides: Partial<ChannelIssue>): ChannelIssue => ({
  target: 'support@forcome.mx',
  status: 'error',
  lastSuccessAt: '2026-09-11T02:04:00.000Z',
  failingSince: '2026-09-11T02:05:00.000Z',
  failures: 3,
  ...overrides,
});

describe('Gmail 卡', () => {
  it('已连接：邮箱数与怎么收取', () => {
    expect(channelCardLines(card({}), STORES)).toEqual([
      '4 个邮箱：2 个亚马逊买家消息、2 个 Shopify 客服',
      '新邮件推送，实时收取',
    ]);
    expect(needsRecheck(card({}))).toBe(false);
  });

  it('同步延迟：每个延迟的邮箱一行在前，其余说明行照常（Q3）', () => {
    const delayed = card({
      status: 'delayed',
      issues: [
        issue({
          status: 'delayed',
          failingSince: null,
          failures: 0,
          lastSuccessAt: '2026-09-11T02:05:00.000Z',
        }),
      ],
    });
    expect(channelCardLines(delayed, STORES)).toEqual([
      'support@forcome.mx 10:05 后未同步成功，超过 10 分钟',
      '4 个邮箱：2 个亚马逊买家消息、2 个 Shopify 客服',
      '新邮件推送，实时收取',
    ]);
    expect(needsRecheck(delayed)).toBe(false);
  });

  it('连接异常：原因与恢复指引、来信暂存、回复进待发队列，卡底「重新检测」（Q2；K7 完整版）', () => {
    const failed = card({ status: 'error', issues: [issue({})] });
    expect(channelCardLines(failed, STORES)).toEqual([
      'support@forcome.mx 访问失败（10:05 起连续 3 次）：请检查全域委派范围与邮箱状态',
      '该邮箱来信暂存，恢复后自动补拉',
      '回复进入待发队列，恢复后按提交顺序自动发出',
    ]);
    expect(needsRecheck(failed)).toBe(true);
  });

  it('几个邮箱同时异常又有延迟：每个一行、次数为实际的连续失败次数，暂存说明写一次，延迟在后（E2、E3）', () => {
    const mixed = card({
      status: 'error',
      issues: [
        issue({ target: 'amz-auto@forcome.com', failingSince: '2026-09-11T02:12:00.000Z' }),
        issue({
          target: 'support@forcome.com',
          status: 'delayed',
          failures: 0,
          failingSince: null,
          lastSuccessAt: '2026-09-11T02:06:00.000Z',
        }),
        issue({ failures: 5 }),
      ],
    });
    expect(channelCardLines(mixed, STORES)).toEqual([
      'amz-auto@forcome.com 访问失败（10:12 起连续 3 次）：请检查全域委派范围与邮箱状态',
      'support@forcome.mx 访问失败（10:05 起连续 5 次）：请检查全域委派范围与邮箱状态',
      '该邮箱来信暂存，恢复后自动补拉',
      '回复进入待发队列，恢复后按提交顺序自动发出',
      'support@forcome.com 10:06 后未同步成功，超过 10 分钟',
    ]);
  });

  it('只有发信异常（sendOnly，收、发各记连续失败）：写「发信失败」，恢复指引同收信（全域委派范围已含发信），不写来信暂存（PRD P18，协调者 2026-12-05）', () => {
    const sendOnly = card({ status: 'error', issues: [issue({ sendOnly: true })] });
    expect(channelCardLines(sendOnly, STORES)).toEqual([
      'support@forcome.mx 发信失败（10:05 起连续 3 次）：请检查全域委派范围与邮箱状态',
      '回复进入待发队列，恢复后按提交顺序自动发出',
    ]);
    expect(needsRecheck(sendOnly)).toBe(true);
  });
});

describe('163 企业邮箱卡（D-28，待办 36：写法同 Gmail 卡，恢复指引按服务商）', () => {
  // 示例：Forcome Auto 的买家消息邮箱在 163 企业邮箱，其余 3 个在 Gmail
  const MIXED = [
    store('amazon', ['amz-direct@forcome.com']),
    store('amazon', ['amz-auto@forcome.com'], 'qiye163'),
    store('shopify', ['support@forcome.com']),
    store('shopify', ['support@forcome.mx']),
  ];
  const qiye = (overrides: Partial<ChannelCard>) => card({ kind: 'qiye163', ...overrides });

  it('已连接：只数 163 企业邮箱的邮箱（Gmail 卡只数 Gmail 的），IMAP 收、SMTP 发', () => {
    expect(channelCardLines(qiye({}), MIXED)).toEqual([
      '1 个邮箱：1 个亚马逊买家消息',
      'IMAP 常驻连接，新邮件实时收取；SMTP 发送回复',
    ]);
    expect(channelCardLines(card({}), MIXED)[0]).toBe(
      '3 个邮箱：1 个亚马逊买家消息、2 个 Shopify 客服',
    );
    expect(needsRecheck(qiye({}))).toBe(false);
  });

  it('同步延迟：每个延迟的邮箱一行在前，其余说明行照常', () => {
    const delayed = qiye({
      status: 'delayed',
      issues: [
        issue({
          target: 'amz-auto@forcome.com',
          status: 'delayed',
          failingSince: null,
          failures: 0,
          lastSuccessAt: '2026-09-11T02:05:00.000Z',
        }),
      ],
    });
    expect(channelCardLines(delayed, MIXED)).toEqual([
      'amz-auto@forcome.com 10:05 后未同步成功，超过 10 分钟',
      '1 个邮箱：1 个亚马逊买家消息',
      'IMAP 常驻连接，新邮件实时收取；SMTP 发送回复',
    ]);
  });

  it('连接异常：原因与恢复指引（客户端授权码与网易后台的 IMAP、SMTP 设置，K7 完整版）、来信暂存、回复进待发队列，卡底「重新检测」', () => {
    const failed = qiye({ status: 'error', issues: [issue({ target: 'amz-auto@forcome.com' })] });
    expect(channelCardLines(failed, MIXED)).toEqual([
      'amz-auto@forcome.com 访问失败（10:05 起连续 3 次）：请检查客户端授权码，以及网易企业邮箱是否开启 IMAP、SMTP 与客户端登录',
      '该邮箱来信暂存，恢复后自动补拉',
      '回复进入待发队列，恢复后按提交顺序自动发出',
    ]);
    expect(needsRecheck(failed)).toBe(true);
  });

  it('只有发信异常（sendOnly）：写「发信失败」接按行测试 SMTP 一行的指引（K8），不写来信暂存（K7 补充小样）；另一个邮箱收信也坏了的照写暂存', () => {
    const sendOnly = qiye({
      status: 'error',
      issues: [issue({ target: 'amz-auto@forcome.com', sendOnly: true })],
    });
    expect(channelCardLines(sendOnly, MIXED)).toEqual([
      'amz-auto@forcome.com 发信失败（10:05 起连续 3 次）：请检查客户端授权码，以及网易企业邮箱是否开启 SMTP',
      '回复进入待发队列，恢复后按提交顺序自动发出',
    ]);
    const both = qiye({
      status: 'error',
      issues: [
        issue({ target: 'amz-auto@forcome.com', sendOnly: true }),
        issue({ target: 'amz-direct@forcome.com', failures: 4 }),
      ],
    });
    expect(channelCardLines(both, MIXED)).toEqual([
      'amz-auto@forcome.com 发信失败（10:05 起连续 3 次）：请检查客户端授权码，以及网易企业邮箱是否开启 SMTP',
      'amz-direct@forcome.com 访问失败（10:05 起连续 4 次）：请检查客户端授权码，以及网易企业邮箱是否开启 IMAP、SMTP 与客户端登录',
      '该邮箱来信暂存，恢复后自动补拉',
      '回复进入待发队列，恢复后按提交顺序自动发出',
    ]);
  });
});

describe('钉钉卡', () => {
  const dingtalk = (overrides: Partial<ChannelCard>) =>
    card({ kind: 'dingtalk', lastSyncAt: '2026-09-11T00:00:00.000Z', ...overrides });

  it('已连接：第一阶段的两行', () => {
    expect(channelCardLines(dingtalk({}), STORES)).toEqual([
      '通讯录：成员与部门每小时同步',
      '工作通知推送；扫码登录',
    ]);
  });

  it('同步延迟与连接异常：第一行换成未同步成功的说明（K20、Q6）', () => {
    const tail = [
      '只提醒管理员，不出全站横幅；成员与部门保持上次结果，登录与权限不受影响',
      '工作通知推送；扫码登录',
    ];
    expect(channelCardLines(dingtalk({ status: 'delayed' }), STORES)).toEqual([
      '通讯录 08:00 后未同步成功，超过 2 小时',
      ...tail,
    ]);
    expect(channelCardLines(dingtalk({ status: 'error' }), STORES)).toEqual([
      '通讯录 08:00 后未同步成功，连续 3 次失败',
      ...tail,
    ]);
    // 从没同步成功过（E4）
    expect(channelCardLines(dingtalk({ status: 'error', lastSyncAt: null }), STORES)).toEqual([
      '通讯录尚未同步成功，连续 3 次失败',
      ...tail,
    ]);
  });
});

describe('订单卡（完整版，合并期第 7 片）', () => {
  it('店铺数与能执行的写动作、同步方式（店铺数按实际接入的算）', () => {
    expect(channelCardLines(card({ kind: 'amazon' }), STORES)).toEqual([
      '2 个店铺 · 退款、取消（审批后执行）',
      '订单经 SP-API 准实时同步',
    ]);
    expect(channelCardLines(card({ kind: 'shopify' }), STORES)).toEqual([
      '2 个店铺 · 退款、改地址、取消、订单备注',
      '订单经 Admin API 准实时同步',
    ]);
    expect(needsRecheck(card({ kind: 'shopify' }))).toBe(false);
    // 没有接入的店铺：照数（卡头为「尚未授权 · 未连接」，K20 卡头小样）
    expect(channelCardLines(card({ kind: 'amazon', status: 'not_connected' }), [])).toEqual([
      '0 个店铺 · 退款、取消（审批后执行）',
      '订单经 SP-API 准实时同步',
    ]);
  });
});

describe('Shopify 卡（待办 11，套用 Gmail 的写法、按店铺）', () => {
  const shopify = (overrides: Partial<ChannelCard>) => card({ kind: 'shopify', ...overrides });

  it('同步延迟：每个延迟的店铺一行在前，其余说明行照常', () => {
    const delayed = shopify({
      status: 'delayed',
      issues: [
        issue({
          target: 'forcome.mx',
          status: 'delayed',
          lastSuccessAt: '2026-09-11T02:05:00.000Z',
          failingSince: null,
          failures: 0,
        }),
      ],
    });
    expect(channelCardLines(delayed, STORES)).toEqual([
      'forcome.mx 10:05 后未同步成功，超过 10 分钟',
      '2 个店铺 · 退款、改地址、取消、订单备注',
      '订单经 Admin API 准实时同步',
    ]);
    expect(needsRecheck(delayed)).toBe(false);
  });

  it('连接异常：每个异常的店铺一行（实际次数）、去向写一次、延迟的店铺在后，卡底「重新检测」', () => {
    const failed = shopify({
      status: 'error',
      issues: [
        issue({ target: 'forcome.com', failures: 5 }),
        issue({ target: 'forcome.mx', failingSince: '2026-09-11T02:12:00.000Z' }),
      ],
    });
    expect(channelCardLines(failed, STORES)).toEqual([
      'forcome.com 访问失败（10:05 起连续 5 次）：请检查 Admin API 应用凭据与授权范围',
      'forcome.mx 访问失败（10:12 起连续 3 次）：请检查 Admin API 应用凭据与授权范围',
      '该店铺订单暂停同步，恢复后自动补拉；已批准的退款、改地址、取消排队，恢复后按顺序执行；来信照常收取',
    ]);
    expect(needsRecheck(failed)).toBe(true);
    const mixed = shopify({
      status: 'error',
      issues: [
        issue({ target: 'forcome.com', status: 'delayed', failingSince: null, failures: 0 }),
        issue({ target: 'forcome.mx' }),
      ],
    });
    expect(channelCardLines(mixed, STORES)).toEqual([
      'forcome.mx 访问失败（10:05 起连续 3 次）：请检查 Admin API 应用凭据与授权范围',
      '该店铺订单暂停同步，恢复后自动补拉；已批准的退款、改地址、取消排队，恢复后按顺序执行；来信照常收取',
      'forcome.com 10:04 后未同步成功，超过 10 分钟',
    ]);
  });
});

describe('亚马逊卡（待办 12 Q1、Q2，套用 Shopify 的写法、按店铺）', () => {
  const amazon = (overrides: Partial<ChannelCard>) =>
    card({ kind: 'amazon', queue: { status: 'normal', backlog: 0 }, ...overrides });

  it('同步延迟：每个延迟的店铺一行在前，其余说明行照常', () => {
    const delayed = amazon({
      status: 'delayed',
      issues: [
        issue({
          target: 'Forcome Auto',
          status: 'delayed',
          lastSuccessAt: '2026-09-11T02:05:00.000Z',
          failingSince: null,
          failures: 0,
        }),
      ],
    });
    expect(channelCardLines(delayed, STORES)).toEqual([
      'Forcome Auto 10:05 后未同步成功，超过 10 分钟',
      '2 个店铺 · 退款、取消（审批后执行）',
      '订单经 SP-API 准实时同步',
    ]);
    expect(needsRecheck(delayed)).toBe(false);
  });

  it('连接异常：每个异常的店铺一行、去向写一次、延迟的店铺在后，卡底「重新检测」；只是 SQS 拉取失败不给「重新检测」', () => {
    const failed = amazon({
      status: 'error',
      issues: [
        issue({ target: 'Forcome Auto' }),
        issue({ target: 'Forcome Direct', status: 'delayed', failingSince: null, failures: 0 }),
      ],
    });
    expect(channelCardLines(failed, STORES)).toEqual([
      'Forcome Auto 访问失败（10:05 起连续 3 次）：请检查 SP-API 应用凭据与卖家授权',
      '该店铺订单暂停同步，恢复后自动补拉；已批准的退款、取消排队，恢复后按顺序执行；来信照常收取',
      'Forcome Direct 10:04 后未同步成功，超过 10 分钟',
    ]);
    expect(needsRecheck(failed)).toBe(true);
    expect(needsRecheck(amazon({ queue: { status: 'failed', backlog: 3 } }))).toBe(false);
  });
});

describe('订单回补行（K20 补充小样，待办 13，协调者 2026-10-06 决定 Q2）', () => {
  const backfill = (overrides: Partial<NonNullable<ChannelCard['backfill']>> = {}) => ({
    days: 90,
    state: 'completed' as const,
    orders: 1284,
    historyLimited: false,
    ...overrides,
  });

  it('四种写法：未开始（灰）、进行中 · 已回补 N 笔（蓝、千分位）、已完成（绿勾）、只回补 60 天的完成后为未开通 read_all_orders（黄）', () => {
    expect(
      orderBackfillLine(card({ kind: 'amazon', backfill: backfill({ state: 'not_started' }) })),
    ).toEqual({ label: '订单回补 90 天', badge: { text: '未开始', tone: 'muted', check: false } });
    expect(
      orderBackfillLine(card({ kind: 'amazon', backfill: backfill({ state: 'running' }) })),
    ).toEqual({
      label: '订单回补 90 天',
      badge: { text: '进行中 · 已回补 1,284 笔', tone: 'info', check: false },
    });
    expect(orderBackfillLine(card({ kind: 'amazon', backfill: backfill() }))).toEqual({
      label: '订单回补 90 天',
      badge: { text: '已完成', tone: 'success', check: true },
    });
    expect(
      orderBackfillLine(
        card({ kind: 'shopify', backfill: backfill({ days: 60, historyLimited: true }) }),
      ),
    ).toEqual({
      label: '订单回补 60 天',
      badge: { text: '未开通 read_all_orders', tone: 'warning', check: false },
    });
    // 60 天还在回补时仍写进行中
    expect(
      orderBackfillLine(
        card({
          kind: 'shopify',
          backfill: backfill({ days: 60, historyLimited: true, state: 'running', orders: 8 }),
        }),
      )?.badge.text,
    ).toBe('进行中 · 已回补 8 笔');
  });

  it('连接异常的卡不显示这一行，同步延迟照写；没有连接上的店铺（后端给 null）也没有这一行', () => {
    expect(
      orderBackfillLine(card({ kind: 'amazon', status: 'error', backfill: backfill() })),
    ).toBeNull();
    expect(
      orderBackfillLine(card({ kind: 'amazon', status: 'delayed', backfill: backfill() })),
    ).not.toBeNull();
    expect(orderBackfillLine(card({ kind: 'amazon', status: 'not_connected' }))).toBeNull();
  });

  it('部分店铺未连接（卡片最差状态为未连接）时照写，按连接上的店铺汇总（协调者 2026-10-06 决定）', () => {
    expect(
      orderBackfillLine(card({ kind: 'amazon', status: 'not_connected', backfill: backfill() })),
    ).toEqual({
      label: '订单回补 90 天',
      badge: { text: '已完成', tone: 'success', check: true },
    });
  });
});

describe('积加 ERP 卡（待办 23，原型 Settings jijia_card()；同步延迟原型没画，照 17TRACK 卡的写法）', () => {
  const jijia = (overrides: Partial<ChannelCard> = {}) =>
    card({ kind: 'jijia', lastSyncAt: '2026-09-11T02:16:00.000Z', ...overrides });

  it('已连接与未连接：两行固定说明', () => {
    const lines = ['亚马逊订单收件人', '库存、售后出库单、单号与运费（积加对接易仓）'];
    expect(channelCardLines(jijia(), STORES)).toEqual(lines);
    expect(channelCardLines(jijia({ status: 'not_connected', lastSyncAt: null }), STORES)).toEqual(
      lines,
    );
    expect(needsRecheck(jijia())).toBe(false);
  });

  it('连接异常：一行原因与恢复指引（次数为实际的连续失败次数）、一行去向，卡底「重新检测」', () => {
    const failed = jijia({
      status: 'error',
      lastSyncAt: '2026-09-11T02:04:00.000Z',
      issues: [issue({ target: '积加 ERP', failures: 4 })],
    });
    expect(channelCardLines(failed, STORES)).toEqual([
      '10:05 起连续 4 次调用失败：请检查 appId、appKey 与出口 IP 白名单',
      '库存、出库单与运费暂停更新；已批准的动作排队，恢复后按顺序执行',
    ]);
    expect(needsRecheck(failed)).toBe(true);
  });

  it('同步延迟：一行未同步成功的说明，其余照常；不给「重新检测」', () => {
    const delayed = jijia({
      status: 'delayed',
      issues: [issue({ target: '积加 ERP', status: 'delayed', failingSince: null, failures: 1 })],
    });
    expect(channelCardLines(delayed, STORES)).toEqual([
      '10:16 后未同步成功，超过 10 分钟',
      '亚马逊订单收件人',
      '库存、售后出库单、单号与运费（积加对接易仓）',
    ]);
    expect(needsRecheck(delayed)).toBe(false);
  });
});

describe('17TRACK 物流轨迹卡（待办 17，原型 Settings 与 K7 的 track_card()）', () => {
  const quota = { used: 3100, total: 10_000 };
  const track17 = (overrides: Partial<ChannelCard> = {}) =>
    card({ kind: 'track17', lastSyncAt: '2026-09-11T02:10:00.000Z', quota, ...overrides });

  it('已连接：一行轮询方式与本月额度；还没查到额度（未连接）时只写轮询方式', () => {
    expect(channelCardLines(track17(), STORES)).toEqual([
      '每 4 小时一轮 · 工单打开时即时查询 · 本月额度 3,100 / 10,000',
    ]);
    expect(
      channelCardLines(track17({ status: 'not_connected', lastSyncAt: null, quota: null }), STORES),
    ).toEqual(['每 4 小时一轮 · 工单打开时即时查询']);
    expect(needsRecheck(track17())).toBe(false);
  });

  it('同步延迟（超过 5 小时）：一行未同步成功的说明、一行去向，再照写已连接那一行；不给「重新检测」', () => {
    const delayed = track17({
      status: 'delayed',
      lastSyncAt: '2026-09-10T20:10:00.000Z',
      issues: [issue({ target: '17TRACK', status: 'delayed', failingSince: null, failures: 2 })],
    });
    expect(channelCardLines(delayed, STORES)).toEqual([
      '04:10 后未同步成功，超过 5 小时',
      '物流轨迹暂停更新，恢复后自动补查',
      '每 4 小时一轮 · 工单打开时即时查询 · 本月额度 3,100 / 10,000',
    ]);
    expect(needsRecheck(delayed)).toBe(false);
  });

  it('连接异常：一行原因与恢复指引（次数为实际的连续失败次数）、一行去向，卡底「重新检测」', () => {
    const failed = track17({
      status: 'error',
      lastSyncAt: '2026-09-11T02:04:00.000Z',
      issues: [issue({ target: '17TRACK', failures: 3 })],
    });
    expect(channelCardLines(failed, STORES)).toEqual([
      '10:05 起连续 3 次查询失败：请检查 API 密钥与本月额度',
      '物流轨迹暂停更新，恢复后自动补查',
    ]);
    expect(needsRecheck(failed)).toBe(true);
  });
});

describe('Shopify 卡「写权限 write_orders」行（待办 23，原型 write_scope_line()、PRD P18）', () => {
  const shopify = (overrides: Partial<ChannelCard> = {}) => card({ kind: 'shopify', ...overrides });

  it('全部授权写「N 个店铺已授权」（绿勾）；有没授权的写店铺名「未授权」（黄），几个用「、」连写', () => {
    expect(writeScopeLine(shopify({ writeAccess: { authorized: 2, unauthorized: [] } }))).toEqual({
      label: '写权限 write_orders',
      badge: { text: '2 个店铺已授权', tone: 'success', check: true },
    });
    expect(
      writeScopeLine(shopify({ writeAccess: { authorized: 1, unauthorized: ['forcome.mx'] } })),
    ).toEqual({
      label: '写权限 write_orders',
      badge: { text: 'forcome.mx 未授权', tone: 'warning', check: false },
    });
    expect(
      writeScopeLine(
        shopify({ writeAccess: { authorized: 0, unauthorized: ['forcome.com', 'forcome.mx'] } }),
      )?.badge.text,
    ).toBe('forcome.com、forcome.mx 未授权');
  });

  it('没查成（null）或卡片连接异常时不显示；别的卡没有这一行', () => {
    expect(writeScopeLine(shopify())).toBeNull();
    expect(
      writeScopeLine(
        shopify({ status: 'error', writeAccess: { authorized: 2, unauthorized: [] } }),
      ),
    ).toBeNull();
    expect(
      writeScopeLine(card({ kind: 'amazon', writeAccess: { authorized: 2, unauthorized: [] } })),
    ).toBeNull();
  });
});
