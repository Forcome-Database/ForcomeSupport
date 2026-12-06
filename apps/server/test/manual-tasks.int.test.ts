import {
  approvalTabCountsSchema,
  manualTaskListSchema,
  navBadgeCountsSchema,
  notificationListSchema,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  approvalTimeLimitsJob,
  createManualTask,
  type ManualTaskInput,
} from '../src/modules/approval';
import { manualTask } from '../src/modules/approval/schema';
import { transaction } from '../src/modules/core';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 人工操作清单的框架（待办 23；PRD 6.4、R-AP-08、R-CL-02、11.4，规格 3.9、1.8「人工操作清单 · 待操作、差异待确认」）：
 * - 生成：截止时刻按工作时间落行（AC-AP-11：周五 16:00 生成，4 个工作小时，截止下周一 11:00）；通知执行人（11.4 manual_task）；
 * - P15「人工操作清单」页签：指派给我、还没结束的，按截止先后；时限的写法按 R-CL-02（@forcome/calendar 的 formatWorkingDeadline）；
 * - 1.8 的兜底：掐掉正常推进（执行人一直不回填、原审批人一直不确认差异；连 approval.time_limits 的一轮也被掐掉），
 *   下一轮 approval.time_limits 扫描把它交给人——到时提醒执行人（差异待确认的提醒原审批人），只提醒一次；一直计入审批角标。
 * 回填、不需要了、差异待确认的产生与两个按钮在第 28 张；本文件把行直接改成「差异待确认」，模拟第 28 张的回填结果。
 * 同一个库上的用例按顺序进行，时钟前后相接。
 */

const fixture = getDemoFixture();
const memberId = (key: string) => fixture.members.find((m) => m.key === key)!.id;
const DIRECT = fixture.stores.find((s) => s.name === 'Forcome Direct')!;

/** 周五 16:00（北京时间） */
const FRIDAY_1600 = '2026-09-11T08:00:00.000Z';
/** 下周一 11:00（北京时间）：4 个工作小时（周五 16:00–18:00、周一 09:00–11:00） */
const MONDAY_1100 = '2026-09-14T03:00:00.000Z';
/** 下周一 16:00：1 个工作日 */
const MONDAY_1600 = '2026-09-14T08:00:00.000Z';

let t: TestHarness;
let liting: ApiClient;
let chenchen: ApiClient;
let zhoumin: ApiClient;
let fallbackId: string;
let trackingId: string;

/** 示例数据里已有的通知：只看测试里新产生的 */
const seenNotices = new Set<string>();

const refund: ManualTaskInput = {
  kind: 'fallback',
  action: 'refund',
  title: '亚马逊退款 MX$889.00',
  storeId: DIRECT.id,
  platform: 'amazon',
  site: 'MX',
  orderId: '302-8811234-9901122',
  sourceNo: 'AP-0911-07',
  customer: 'Mateo Rivas',
  steps: [
    '登录 Seller Central（Forcome Direct · MX）',
    '订单 302-8811234-9901122 → 退款 MX$889.00',
    '原因选「客户退货」',
  ],
  assigneeId: memberId('liting'),
  originalApproverId: memberId('zhoumin'),
};

beforeAll(async () => {
  t = await startTestHarness();
  await t.loadFixtures();
  liting = await t.loginAs({ member: 'liting' });
  chenchen = await t.loginAs({ member: 'chenchen' });
  zhoumin = await t.loginAs({ member: 'zhoumin' });
  for (const client of [liting, chenchen, zhoumin]) {
    for (const item of await noticeItems(client)) seenNotices.add(item.id);
  }
  t.clock.set(FRIDAY_1600);
});

afterAll(async () => {
  await t.close();
});

async function noticeItems(client: ApiClient) {
  const res = await client.get('/api/notifications');
  expect(res.status).toBe(200);
  return notificationListSchema.parse(await res.json()).items;
}

/** 某人新收到的人工操作清单通知（新的在前） */
async function taskNotices(client: ApiClient) {
  return (await noticeItems(client))
    .filter((n) => n.type.startsWith('manual_task'))
    .filter((n) => !seenNotices.has(n.id))
    .map((n) => ({ type: n.type, title: n.title, body: n.body }));
}

async function listTasks(client: ApiClient) {
  const res = await client.get('/api/approvals/manual-tasks');
  expect(res.status).toBe(200);
  return manualTaskListSchema.parse(await res.json()).items;
}

async function tabs(client: ApiClient) {
  const res = await client.get('/api/approvals/tabs');
  expect(res.status).toBe(200);
  return approvalTabCountsSchema.parse(await res.json());
}

async function approvalsBadge(client: ApiClient) {
  const res = await client.get('/api/nav/badges');
  expect(res.status).toBe(200);
  return navBadgeCountsSchema.parse(await res.json()).badges.find((b) => b.section === 'approvals')
    ?.count;
}

async function create(input: ManualTaskInput) {
  const id = await transaction(t.runtime, (tx) => createManualTask(tx, input));
  await t.runJobs();
  return id;
}

describe('生成与 P15「人工操作清单」页签', () => {
  it('AC-AP-11：周五 16:00 生成的清单（4 个工作小时）截止下周一 11:00；卡上写「剩 4 个工作小时」「09-14 周一 11:00 截止」；通知执行人', async () => {
    const before = {
      badge: await approvalsBadge(liting),
      tabs: (await tabs(liting)).manualTasks,
    };
    fallbackId = await create(refund);

    const [item] = await listTasks(liting);
    expect(item).toMatchObject({
      id: fallbackId,
      kind: 'fallback',
      status: 'open',
      action: 'refund',
      title: '亚马逊退款 MX$889.00',
      sourceNo: 'AP-0911-07',
      customer: 'Mateo Rivas',
      storeId: DIRECT.id,
      storeName: 'Forcome Direct',
      platform: 'amazon',
      site: 'MX',
      orderId: '302-8811234-9901122',
      steps: refund.steps,
      createdAt: FRIDAY_1600,
      dueAt: MONDAY_1100,
      timing: {
        remaining: '剩 4 个工作小时',
        overdue: false,
        tone: 'normal',
        limit: '4 个工作小时',
        created: '16:00',
        deadline: '09-14 周一 11:00 截止',
      },
      assigneeId: memberId('liting'),
      assigneeName: '李婷',
      reconcile: null,
    });
    expect(await taskNotices(liting)).toEqual([
      {
        type: 'manual_task',
        title: '人工操作清单待操作',
        body: '亚马逊退款 MX$889.00 · 4 个工作小时内完成，09-14 周一 11:00 截止',
      },
    ]);
    // 页签的数与审批角标（「待我执行」）各加 1
    expect((await tabs(liting)).manualTasks).toBe(before.tabs + 1);
    expect(await approvalsBadge(liting)).toBe((before.badge ?? 0) + 1);
  });

  it('查件清单 1 个工作日：周五 16:00 生成，截止下周一 16:00；按截止先后排在后面', async () => {
    trackingId = await create({
      ...refund,
      kind: 'tracking',
      action: 'tracking_lookup',
      title: '查件 · 1Z999AA10123456784',
      sourceNo: 'TK-0911-031',
      steps: ['到承运商官网查询 1Z999AA10123456784', '把查到的轨迹回填'],
      originalApproverId: null,
    });
    const items = await listTasks(liting);
    expect(items.map((i) => i.id)).toEqual([fallbackId, trackingId]);
    expect(items[1]).toMatchObject({
      dueAt: MONDAY_1600,
      timing: {
        remaining: '剩 1 个工作日',
        limit: '1 个工作日',
        created: '16:00',
        deadline: '09-14 周一 16:00 截止',
      },
    });
  });

  it('只列指派给本人的：陈晨的页签是空的', async () => {
    expect(await listTasks(chenchen)).toEqual([]);
    expect((await tabs(chenchen)).manualTasks).toBe(0);
  });

  it('跨天后按当时的时刻写：下周一 09:30 为「剩 2 个工作小时」「11:00 截止」，生成时刻写「09-11 周五 16:00」', async () => {
    t.clock.set('2026-09-14T01:30:00.000Z');
    const [item] = await listTasks(liting);
    expect(item?.timing).toEqual({
      remaining: '剩 2 个工作小时',
      overdue: false,
      tone: 'normal',
      limit: '4 个工作小时',
      created: '09-11 周五 16:00',
      deadline: '11:00 截止',
    });
  });
  it('着色同审批单卡：下周一 10:00 只剩 1 个工作小时转黄（R-CL-02，阈值按工作小时算）', async () => {
    t.clock.set('2026-09-14T02:00:00.000Z');
    const [item] = await listTasks(liting);
    expect(item?.timing).toMatchObject({ remaining: '剩 1 个工作小时', tone: 'warning' });
  });
});

describe('1.8「人工操作清单 · 待操作、差异待确认」：掐掉正常推进，approval.time_limits 交给人', () => {
  it('执行人一直不回填：到截止那一轮扫描被掐掉，下一轮仍提醒执行人，只提醒一次；一直计入审批角标', async () => {
    // 还没到截止：扫描不提醒
    t.clock.set('2026-09-14T02:59:00.000Z');
    await t.scanTimeLimits();
    expect(await taskNotices(liting)).toHaveLength(2);

    // 到了截止：这一轮 approval.time_limits 被掐掉（处理者抛错直到重试用尽）
    t.clock.set(MONDAY_1100);
    await t.enqueue(approvalTimeLimitsJob, {});
    expect((await t.exhaustJobs(approvalTimeLimitsJob)).jobs).toBe(1);
    expect(await taskNotices(liting)).toHaveLength(2);

    // 下一分钟的扫描：提醒执行人
    t.clock.advance({ minutes: 1 });
    await t.scanTimeLimits();
    const notices = await taskNotices(liting);
    expect(notices[0]).toEqual({
      type: 'manual_task',
      title: '人工操作清单已超时',
      body: '亚马逊退款 MX$889.00 · 11:00 截止，请尽快处理',
    });
    expect(notices).toHaveLength(3);
    const [item] = await listTasks(liting);
    expect(item?.timing).toMatchObject({
      remaining: '已超时 1 个工作小时',
      overdue: true,
      tone: 'danger',
    });

    // 再扫：不重复提醒；仍在人手上，计入角标
    t.clock.advance({ minutes: 10 });
    await t.scanTimeLimits();
    expect(await taskNotices(liting)).toHaveLength(3);
    expect((await tabs(liting)).manualTasks).toBe(2);
  });

  it('差异待确认：计入原审批人的审批角标（不计入执行人的页签数）；截止过了提醒原审批人一次', async () => {
    const zhouminBadge = (await approvalsBadge(zhoumin)) ?? 0;
    // 第 28 张的回填结果：查件清单回填有差异，转差异待确认（等原审批人周敏确认）
    await t.runtime.db
      .update(manualTask)
      .set({ status: 'discrepancy', originalApproverId: memberId('zhoumin') })
      .where(eq(manualTask.id, trackingId));
    expect(await approvalsBadge(zhoumin)).toBe(zhouminBadge + 1);
    expect((await tabs(liting)).manualTasks).toBe(1);
    // 执行人的页签里仍看得到（状态差异待确认）
    expect((await listTasks(liting)).find((i) => i.id === trackingId)?.status).toBe('discrepancy');

    t.clock.set(MONDAY_1600);
    await t.scanTimeLimits();
    expect(await taskNotices(zhoumin)).toEqual([
      {
        type: 'manual_task_discrepancy',
        title: '回填差异待确认已超时',
        body: '查件 · 1Z999AA10123456784 · 16:00 截止，请尽快确认',
      },
    ]);
    t.clock.advance({ minutes: 5 });
    await t.scanTimeLimits();
    expect(await taskNotices(zhoumin)).toHaveLength(1);
  });

  it('已回填或不需要了的不再提醒、不计入角标', async () => {
    const before = (await approvalsBadge(liting)) ?? 0;
    const closed = await create(refund);
    expect(await approvalsBadge(liting)).toBe(before + 1);
    await t.runtime.db
      .update(manualTask)
      .set({ status: 'filled' })
      .where(eq(manualTask.id, closed));
    expect(await approvalsBadge(liting)).toBe(before);
    const notices = (await taskNotices(liting)).length;
    t.clock.advance({ days: 3 });
    await t.scanTimeLimits();
    expect(await taskNotices(liting)).toHaveLength(notices);
    expect((await listTasks(liting)).map((i) => i.id)).not.toContain(closed);
  });
});

describe('「核对后确认」（E-35）：卡上要的动作、金额、提交与对账时刻随列表下发', () => {
  it('结果不明的退款：列表带 reconcile 的四格与横幅正文；4 个工作小时', async () => {
    const shopify = fixture.stores.find((s) => s.name === 'forcome.com')!;
    const at = t.clock.now();
    const id = await create({
      kind: 'reconcile',
      action: 'refund',
      title: 'Shopify 部分退款 $64.00',
      storeId: shopify.id,
      platform: 'shopify',
      site: 'US',
      orderId: '#1059',
      sourceNo: 'AP-0911-08',
      customer: 'Chloe Adams',
      steps: ['登录 Shopify 后台 forcome.com，打开订单 #1059'],
      assigneeId: memberId('liting'),
      reconcile: {
        attemptId: 'attempt-1',
        actionLabel: 'Shopify 部分退款',
        amount: '$64.00',
        submittedAt: at.toISOString(),
        checkedAt: at.toISOString(),
        clues: [],
        detail: '经 Shopify Admin API 提交，接口超时没有返回结果',
      },
    });
    const item = (await listTasks(liting)).find((i) => i.id === id);
    expect(item).toMatchObject({
      kind: 'reconcile',
      timing: { limit: '4 个工作小时' },
      reconcile: {
        actionLabel: 'Shopify 部分退款',
        amount: '$64.00',
        submittedAt: at.toISOString(),
        checkedAt: at.toISOString(),
        detail: '经 Shopify Admin API 提交，接口超时没有返回结果',
      },
    });
    expect((await taskNotices(liting))[0]?.title).toBe('人工操作清单 · 结果不明请核对');
  });
});
