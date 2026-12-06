import type { InboxSegmentCounts, OrderCard } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import {
  clearedExits,
  infoSummary,
  letterMeta,
  orderSummary,
  queueFooter,
  slaMeterWords,
} from './inbox-words';

/* 收件箱 P01–P03 的写法（待办 06）：数值取原型 Main、TicketEmail、TicketEscalated 与 I9 的画面 */

const NOW = new Date('2026-09-10T10:20:00+08:00');
const after = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();

const COUNTS: InboxSegmentCounts = {
  needs_action: 4,
  draft_review: 3,
  handoff: 1,
  approval: 2,
  waiting: 4,
  all: 10,
};

describe('标题区 SLA 胶囊', () => {
  it('亚马逊剩 5h 40m：黄色，进度条 23%（P01）', () => {
    expect(slaMeterWords({ target: 'platform', dueAt: after(340) }, NOW)).toEqual({
      label: '亚马逊 24h SLA',
      text: '剩 5h 40m',
      tone: 'warning',
      percent: 23,
    });
  });

  it('内部目标剩 22h 52m：不带「· 内部」，灰字、进度条 95%（P02）', () => {
    expect(slaMeterWords({ target: 'internal', dueAt: after(22 * 60 + 52) }, NOW)).toEqual({
      label: '内部目标',
      text: '剩 22h 52m',
      tone: 'normal',
      percent: 95,
    });
  });

  it('剩 0h 55m：红色，进度条最少 6%（P03）；已超时只写「SLA · 已超时 2h 00m」（I9）', () => {
    expect(slaMeterWords({ target: 'platform', dueAt: after(55) }, NOW)).toMatchObject({
      text: '剩 0h 55m',
      tone: 'danger',
      percent: 6,
    });
    expect(slaMeterWords({ target: 'internal', dueAt: after(-120) }, NOW)).toEqual({
      label: 'SLA',
      text: '已超时 2h 00m',
      tone: 'danger',
      percent: 6,
    });
  });
});

describe('来信卡头', () => {
  it('亚马逊写「亚马逊买家消息 · 月-日 时:分」；其余写服务商与进线邮箱，服务商取不到只写地址', () => {
    const at = '2026-09-11T09:12:00+08:00';
    expect(
      letterMeta({ channel: 'amazon', mailbox: 'amz-direct@forcome.com', arrivedAt: at }, {}),
    ).toBe('亚马逊买家消息 · 09-11 09:12');
    expect(
      letterMeta(
        { channel: 'shopify', mailbox: 'support@forcome.com', arrivedAt: at },
        { 'support@forcome.com': 'gmail' },
      ),
    ).toBe('Gmail · support@forcome.com · 09-11 09:12');
    expect(
      letterMeta(
        { channel: 'email', mailbox: 'amz-auto@forcome.com', arrivedAt: at },
        { 'amz-auto@forcome.com': 'qiye163' },
      ),
    ).toBe('163 企业邮箱 · amz-auto@forcome.com · 09-11 09:12');
    expect(letterMeta({ channel: 'email', mailbox: 'x@forcome.com', arrivedAt: at }, {})).toBe(
      'x@forcome.com · 09-11 09:12',
    );
  });

  it('第 2 封起的客户来信末尾写「第 n 封来信」（P03）；第 1 封与生产厂、承运商的来信不写', () => {
    const at = '2026-09-10T11:15:00+08:00';
    const amazon = { channel: 'amazon' as const, mailbox: 'amz-direct@forcome.com', arrivedAt: at };
    expect(letterMeta(amazon, {}, 2)).toBe('亚马逊买家消息 · 09-10 11:15 · 第 2 封来信');
    expect(letterMeta(amazon, {}, 1)).toBe('亚马逊买家消息 · 09-10 11:15');
    expect(letterMeta(amazon, {}, undefined)).toBe('亚马逊买家消息 · 09-10 11:15');
    expect(
      letterMeta(
        { channel: 'shopify', mailbox: 'support@forcome.com', arrivedAt: at },
        { 'support@forcome.com': 'gmail' },
        3,
      ),
    ).toBe('Gmail · support@forcome.com · 09-10 11:15 · 第 3 封来信');
  });
});

describe('列表底部的说明与 I2 的出口', () => {
  it('需处理：两行；计数为 0 的分段不写，都为 0 没有第二行；其余分段只有第一行', () => {
    expect(queueFooter('needs_action', COUNTS)).toEqual({
      listed: '需处理的 4 张已全部列出',
      elsewhere: '待审批 2 · 等待中 4 在对应分段查看',
    });
    expect(queueFooter('needs_action', { ...COUNTS, approval: 0 }).elsewhere).toBe(
      '等待中 4 在对应分段查看',
    );
    expect(
      queueFooter('needs_action', { ...COUNTS, approval: 0, waiting: 0 }).elsewhere,
    ).toBeNull();
    expect(queueFooter('all', COUNTS)).toEqual({
      listed: '全部的 10 张已全部列出',
      elsewhere: null,
    });
  });

  it('I2：「查看全部 10 张」「看待审批 3 张」，计数为 0 的不出', () => {
    const cleared = { ...COUNTS, needs_action: 0, draft_review: 0, handoff: 0, approval: 3 };
    expect(clearedExits(cleared)).toEqual([
      { segment: 'all', label: '查看全部 10 张' },
      { segment: 'approval', label: '看待审批 3 张' },
    ]);
    expect(clearedExits({ ...cleared, approval: 0 })).toEqual([
      { segment: 'all', label: '查看全部 10 张' },
    ]);
    expect(clearedExits({ ...cleared, approval: 0, all: 0 })).toEqual([]);
  });
});

describe('订单卡折叠时的摘要（P03）', () => {
  const order: OrderCard = {
    number: '702-1234567-1234567',
    platform: 'amazon',
    status: 'SHIPPED',
    cancelled: false,
    updatedAt: '2026-08-27T10:00:00+08:00',
    syncedAt: '2026-09-10T09:02:00+08:00',
    items: [{ title: 'V2 车载吸尘器', quantity: 1 }],
    total: { amount: '889.00', currency: 'MXN' },
    usd: '49.39',
    fulfillmentChannel: 'MFN',
    promisedDeliveryBy: null,
    shipTo: null,
    tracking: [],
  };

  it('金额 · 平台状态，金额不带折算（原型「MX$889.00 · 08-27 签收」，签收日期随待办 17）；没有金额只写状态', () => {
    expect(orderSummary(order)).toBe('MX$889.00 · 已发货');
    expect(orderSummary({ ...order, total: null, usd: null, status: 'PENDING' })).toBe('待付款');
  });
});

describe('工单信息卡的摘要', () => {
  it('SLA 口径 · 负责人；没有负责人写「未分配」', () => {
    expect(infoSummary('platform', '李婷')).toBe('亚马逊 24h SLA · 李婷');
    expect(infoSummary('internal', null)).toBe('内部目标 · 未分配');
  });
});
