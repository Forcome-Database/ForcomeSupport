import {
  notificationListSchema,
  notificationOpenPath,
  type NotificationList,
  type NotificationReason,
  type NotificationType,
  type Role,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sendWorkNotificationsJob, transaction } from '../src/modules/core';
import { notification } from '../src/modules/core/schema';
import { dingtalkClient, FAKE_DINGTALK_LINK_SETTINGS } from '../src/modules/integration';
import {
  notifyByRule,
  writeTeamSettings,
  type NotifyPayload,
  type NotifyScope,
  type TeamSettings,
} from '../src/modules/org';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 通知选人（合并期规格 2.6，待办 05；PRD 11.1 Notification「接收原因」、11.4 表与表后「接收人与店铺数据范围」、D-29 ②）：
 * org 的 notifyByRule 按 11.4 逐种取人、写接收原因、定渠道，调 core 的 sendNotification 投递。
 * 备用审批人与 P20 按人指定的（销售对接人、安全事故另加的人）不按店铺范围过滤；收得到不等于打得开——接收人没有系统角色、
 * 或店铺范围不含对象的店铺时，钉钉卡片不带「打开」，铃铛里那条照常显示但不是链接（协调者 2026-12-05，PRD 11.4 v2.58）。
 * 按对象取的人（工单负责人、有权审批的人等）由触发通知的模块给出；这里直接调 notifyByRule 当那个模块。
 */

const stores = getDemoFixture().stores;
const storeId = (name: string) => stores.find((s) => s.name === name)!.id;
const DIRECT = storeId('Forcome Direct');
const MX = storeId('forcome.mx');

let t: TestHarness;
const dingtalk = () => t.clients.fake(dingtalkClient);

beforeAll(async () => {
  t = await startTestHarness();
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  dingtalk().reset();
  // 每条用例自己的团队设置：先清空
  await setTeam({ backupApproverId: null, salesContactId: null, safetyMemberIds: [] });
  await setTeam({ safetyRoles: ['supervisor', 'aftersales_owner'] });
});

async function setTeam(patch: Partial<Omit<TeamSettings, 'version' | 'updatedAt'>>) {
  await transaction(t.runtime, (tx) => writeTeamSettings(tx, patch));
}

let serial = 0;

/** 新建一位在职成员（每条用例自己的人），带钉钉账号；返回成员 ID 与钉钉用户 ID */
async function person(
  roles: Role[],
  storeIds?: string[],
  options: { dingtalk?: boolean } = {},
): Promise<{ id: string; dingtalkUserId: string | null }> {
  serial += 1;
  const dingtalkUserId = options.dingtalk === false ? null : `rule-user-${serial}`;
  const id = await t.addMember({
    name: `选人${serial}`,
    dept: 'FSH / 客服部',
    roles,
    allStores: storeIds === undefined,
    storeIds,
    dingtalkUserId,
  });
  return { id, dingtalkUserId };
}

const content = (title: string, object: NotifyPayload['object']): NotifyPayload => ({
  title,
  body: `${title}的说明`,
  object,
});

function notify(type: NotificationType, scope: NotifyScope, payload: NotifyPayload) {
  return transaction(t.runtime, (tx) => notifyByRule(tx, type, scope, payload));
}

/** 发给这个人的（成员 ID → 接收原因） */
function reasonOf(
  delivered: readonly { memberId: string; reason: NotificationReason }[],
  memberId: string,
): NotificationReason | undefined {
  return delivered.find((d) => d.memberId === memberId)?.reason;
}

async function bell(client: ApiClient): Promise<NotificationList> {
  const res = await client.get('/api/notifications');
  expect(res.status).toBe(200);
  return notificationListSchema.parse(await res.json());
}

/** 5 分钟后跑发送任务，返回发给这位钉钉用户的卡片 */
async function cardsFor(dingtalkUserId: string | null) {
  t.clock.advance({ minutes: 6 });
  await t.enqueue(sendWorkNotificationsJob, {});
  await t.runJobs();
  return dingtalk().sent.filter((s) => dingtalkUserId && s.userIds.includes(dingtalkUserId));
}

describe('按角色：有该角色的在职成员，接收原因「角色」', () => {
  it('不按店铺发的类型发给全部在职的该角色；按店铺发的只发给店铺范围包含该店铺的', async () => {
    const admin = await person(['admin']);
    const directSupervisor = await person(['supervisor'], [DIRECT]);
    const mxSupervisor = await person(['supervisor'], [MX]);

    const channel = await notify(
      'channel_disconnected',
      {},
      content('渠道异常', { type: 'channel', id: 'gmail', label: 'P18 · Gmail' }),
    );
    expect(reasonOf(channel, admin.id)).toBe('role');
    expect(reasonOf(channel, directSupervisor.id)).toBe('role');
    expect(reasonOf(channel, mxSupervisor.id)).toBe('role');

    const placed = await notify(
      'unassigned_mail_placed',
      { storeId: DIRECT },
      content('自动归位', { type: 'ticket', id: 'T-20260911-0101', label: 'T-20260911-0101' }),
    );
    expect(reasonOf(placed, directSupervisor.id)).toBe('role');
    expect(reasonOf(placed, mxSupervisor.id)).toBeUndefined();
  });

  it('按店铺发的类型不给店铺时报错（R-ST-06）', async () => {
    await expect(
      notify(
        'unassigned_mail_placed',
        {},
        content('没给店铺', { type: 'ticket', id: 'T-1', label: 'T-1' }),
      ),
    ).rejects.toThrow(/按店铺发/);
  });
});

describe('按对象：触发通知的模块给出的人，接收原因「负责人」；取不到人时按 11.4 括号里的改发', () => {
  const ticket = { type: 'ticket' as const, id: 'T-20260911-0201', label: 'T-20260911-0201' };

  it('工单负责人收到「关联售后单需要回复客户」；没有负责人、负责人已停用或店铺范围不含该店铺时改发客服主管', async () => {
    const owner = await person(['agent'], [DIRECT]);
    const mxOwner = await person(['agent'], [MX]);
    const supervisor = await person(['supervisor'], [DIRECT]);

    const toOwner = await notify(
      'aftersales_reply_needed',
      { storeId: DIRECT, people: { ticket_owner: [owner.id] } },
      content('需要回复', ticket),
    );
    expect(toOwner).toEqual([{ memberId: owner.id, reason: 'assignee' }]);

    const noOwner = await notify(
      'aftersales_reply_needed',
      { storeId: DIRECT, people: { ticket_owner: [] } },
      content('没有负责人', ticket),
    );
    expect(reasonOf(noOwner, supervisor.id)).toBe('role');
    expect(reasonOf(noOwner, owner.id)).toBeUndefined();

    // 负责人的店铺范围不含该店铺：他不收（R-ST-06），按没有负责人改发
    const outOfScope = await notify(
      'aftersales_reply_needed',
      { storeId: DIRECT, people: { ticket_owner: [mxOwner.id] } },
      content('范围外的负责人', ticket),
    );
    expect(reasonOf(outOfScope, mxOwner.id)).toBeUndefined();
    expect(reasonOf(outOfScope, supervisor.id)).toBe('role');
  });

  it('同一人按几种都该收到时只收一条，接收原因取 11.4 里先写的那种', async () => {
    const supervisor = await person(['supervisor']);
    await setTeam({ safetyMemberIds: [supervisor.id] });
    const delivered = await notify(
      'safety_incident',
      { storeId: DIRECT },
      content('安全事故', ticket),
    );
    expect(delivered.filter((d) => d.memberId === supervisor.id)).toEqual([
      { memberId: supervisor.id, reason: 'role' },
    ]);
  });
});

describe('备用审批人（R-AP-02、R-AP-03、D-29 ②）：接收原因「备用审批人」，不按店铺范围过滤', () => {
  const approval = { type: 'approval' as const, id: 'AP-20260911-001', label: 'AP-20260911-001' };

  it('店铺范围内无人可审时新审批单转给备用审批人；他的店铺范围不含该店铺也照样收到，铃铛里看得到、计未读，但不是链接', async () => {
    const backup = await person(['aftersales_owner'], [MX]);
    await setTeam({ backupApproverId: backup.id });
    const client = await t.loginAs({ memberId: backup.id });
    const before = await bell(client);

    const delivered = await notify(
      'approval_new',
      { storeId: DIRECT, people: { eligible_approver: [] } },
      content('新审批单', approval),
    );
    expect(delivered).toEqual([{ memberId: backup.id, reason: 'backup_approver' }]);

    const after = await bell(client);
    const item = after.items.find((i) => i.object.id === approval.id);
    expect(item).toMatchObject({ title: '新审批单', read: false, inScope: false });
    expect(after.unread).toBe(before.unread + 1);
    // 接收原因落库（PRD 11.1 Notification「接收原因」）
    const [row] = await t.runtime.db
      .select({ reason: notification.reason })
      .from(notification)
      .where(eq(notification.recipientId, backup.id));
    expect(row?.reason).toBe('backup_approver');
  });

  it('有人可审时不转备用审批人；剩 1 小时同时提醒审批人与备用审批人', async () => {
    const backup = await person(['aftersales_owner'], [MX]);
    const approver = await person(['supervisor'], [DIRECT]);
    await setTeam({ backupApproverId: backup.id });

    const created = await notify(
      'approval_new',
      { storeId: DIRECT, people: { eligible_approver: [approver.id] } },
      content('新审批单', approval),
    );
    expect(created).toEqual([{ memberId: approver.id, reason: 'assignee' }]);

    const dueSoon = await notify(
      'approval_due_soon',
      { storeId: DIRECT, people: { approver: [approver.id] } },
      content('审批剩 1 小时', approval),
    );
    expect(dueSoon).toEqual([
      { memberId: approver.id, reason: 'assignee' },
      { memberId: backup.id, reason: 'backup_approver' },
    ]);
  });
});

describe('P20 按人指定的接收人（接收原因「指定」）：不按店铺范围过滤；收得到不等于打得开（协调者 2026-12-05）', () => {
  const ticket = { type: 'ticket' as const, id: 'T-20260911-0301', label: 'T-20260911-0301' };

  it('没有角色的销售对接人收到批发摘要的钉钉卡片，卡片没有「打开」按钮（只发钉钉，内容写全）', async () => {
    const sales = await person([]);
    await setTeam({ salesContactId: sales.id });

    const delivered = await notify(
      'wholesale_summary',
      { storeId: DIRECT },
      { ...content('批发与合作的内部摘要', ticket), body: '客户 Acme 询价 200 套，回复已发出' },
    );
    expect(delivered).toEqual([{ memberId: sales.id, reason: 'designated' }]);

    const [card] = await cardsFor(sales.dingtalkUserId);
    expect(card?.card.open).toBeNull();
    expect(card?.msg).toEqual({
      msgtype: 'markdown',
      markdown: { title: card?.card.title, text: card?.card.markdown },
    });
    expect(card?.text).toContain('客户 Acme 询价 200 套，回复已发出');
  });

  it('销售对接人没有钉钉账号时什么也收不到（只发钉钉）', async () => {
    const sales = await person([], undefined, { dingtalk: false });
    await setTeam({ salesContactId: sales.id });
    const delivered = await notify(
      'wholesale_summary',
      { storeId: DIRECT },
      content('批发摘要', ticket),
    );
    expect(delivered).toEqual([]);
  });

  it('店铺范围外的「另加的人」收到安全事故通知：钉钉卡片和铃铛都有，卡片不带「打开」，铃铛这条不是链接', async () => {
    const designee = await person(['agent'], [MX]);
    const supervisor = await person(['supervisor'], [DIRECT]);
    await setTeam({ safetyMemberIds: [designee.id] });
    const client = await t.loginAs({ memberId: designee.id });

    const delivered = await notify(
      'safety_incident',
      { storeId: DIRECT },
      { ...content('安全事故', ticket), body: '来信原文：it started to smoke' },
    );
    expect(reasonOf(delivered, designee.id)).toBe('designated');
    expect(reasonOf(delivered, supervisor.id)).toBe('role');

    const item = (await bell(client)).items.find((i) => i.object.id === ticket.id);
    expect(item).toMatchObject({ title: '安全事故', inScope: false, read: false });

    const [designeeCard] = await cardsFor(designee.dingtalkUserId);
    expect(designeeCard?.msg.msgtype).toBe('markdown');
    expect(designeeCard?.text).toContain('来信原文：it started to smoke');
    // 范围内按角色收到的人：卡片带「打开」，在钉钉里免登进该工单
    const [supervisorCard] = dingtalk().sent.filter((s) =>
      s.userIds.includes(supervisor.dingtalkUserId ?? ''),
    );
    expect(supervisorCard?.msg).toMatchObject({
      msgtype: 'action_card',
      action_card: { single_title: '打开' },
    });
    const link =
      supervisorCard?.msg.msgtype === 'action_card'
        ? new URL(supervisorCard.msg.action_card.single_url)
        : null;
    expect(link?.searchParams.get('redirect_url')).toBe(
      `${FAKE_DINGTALK_LINK_SETTINGS.appBaseUrl}${notificationOpenPath('safety_incident', ticket)}`,
    );
  });

  it('按角色发的安全事故通知，店铺范围外的人收不到；P20 改了安全事故的角色就按改后的取', async () => {
    const mxSupervisor = await person(['supervisor'], [MX]);
    const directOwner = await person(['aftersales_owner'], [DIRECT]);
    const directAgent = await person(['agent'], [DIRECT]);

    const delivered = await notify(
      'safety_incident',
      { storeId: DIRECT },
      content('安全事故', ticket),
    );
    expect(reasonOf(delivered, mxSupervisor.id)).toBeUndefined();
    expect(reasonOf(delivered, directOwner.id)).toBe('role');
    expect(reasonOf(delivered, directAgent.id)).toBeUndefined();

    await setTeam({ safetyRoles: ['agent'] });
    const changed = await notify(
      'safety_incident',
      { storeId: DIRECT },
      content('安全事故（改了角色）', ticket),
    );
    expect(reasonOf(changed, directAgent.id)).toBe('role');
    expect(reasonOf(changed, directOwner.id)).toBeUndefined();
  });
});

describe('渠道与回放', () => {
  it('11.4 只有站内的类型不排钉钉；历史回放里什么也不发', async () => {
    const admin = await person(['admin']);
    await notify(
      'channel_recovered',
      {},
      content('已恢复', { type: 'channel', id: 'gmail', label: 'P18 · Gmail' }),
    );
    expect(await cardsFor(admin.dingtalkUserId)).toEqual([]);

    const replayed = await transaction({ ...t.runtime, replay: true }, (tx) =>
      notifyByRule(
        tx,
        'channel_disconnected',
        {},
        content('回放', { type: 'channel', id: 'gmail', label: 'P18 · Gmail' }),
      ),
    );
    expect(replayed).toEqual([]);
  });
});
