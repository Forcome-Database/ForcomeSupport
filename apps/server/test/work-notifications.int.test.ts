import {
  devNotificationResponseSchema,
  NOTIFICATION_PANEL_OPEN_PATH,
  notificationOpenPath,
  notificationTypeDefinitions,
  notificationTypes,
  type NotificationContent,
  type NotificationType,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createJobHandlers } from '../src/jobs';
import {
  defineJob,
  handleJob,
  sendNotification,
  sendWorkNotificationsJob,
  transaction,
} from '../src/modules/core';
import {
  dingtalkClient,
  dingtalkOpenLink,
  FAKE_DINGTALK_LINK_SETTINGS,
  type SentWorkNotification,
} from '../src/modules/integration';
import { notifyByRule, writeTeamSettings } from '../src/modules/org';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 钉钉工作通知（待办 05；规格 core「钉钉工作通知发送（内容带对象编号与时间，同一人 5 分钟内合并）」、PRD 11.4「渠道」、ADR 0010）：
 * 11.4 里要同时发钉钉的通知类型（渠道连接异常、未归属店铺来信），按 11.4 发通知时（org 的 notifyByRule → core 的 sendNotification）
 * 一并排入；每分钟的发送任务把同一人最早一条已等满 5 分钟的全部待发合成一张卡片发出（合并期待办 05 从文本升级成卡片：标题行下
 * 逐条列出，底部「打开」，D-29 ③）。这里经开发登录环境的示例通知接口（与业务调用方同一个 notifyByRule）产生；发送任务在测试里用
 * t.enqueue 显式排。
 */

const GMAIL_DOWN: NotificationContent = {
  type: 'channel_disconnected',
  title: 'Gmail 连接异常',
  body: 'support@forcome.mx 连续 3 次失败，来信暂存',
  object: { type: 'channel', id: 'gmail', label: 'P18 · Gmail' },
};
const SHOPIFY_DOWN: NotificationContent = {
  type: 'channel_disconnected',
  title: 'Shopify Admin API 连接异常',
  body: 'forcome.com 连续 3 次失败',
  object: { type: 'channel', id: 'shopify', label: 'P18 · Shopify Admin API' },
};

/** 示范的流水线任务（同 notifications.int.test.ts）：历史回放（26）在回放的运行时里跑它 */
const demoJob = defineJob('channel.demo_disconnected', z.object({}));
const demoHandler = handleJob(demoJob, async (_payload, { runtime }) => {
  const { type, ...content } = GMAIL_DOWN;
  await transaction(runtime, (tx) => notifyByRule(tx, type, {}, content));
});

let t: TestHarness;
const dingtalk = () => t.clients.fake(dingtalkClient);

/** 按 11.4 发一条通知（示例通知接口），返回发给了谁 */
async function notify(content: NotificationContent, at: string): Promise<string[]> {
  const res = await t.api.post('/api/dev/notifications', { ...content, at });
  expect(res.status).toBe(200);
  return devNotificationResponseSchema.parse(await res.json()).recipients;
}

/** 到某个时刻跑一次每分钟的发送任务 */
async function sendAt(at: string) {
  t.clock.set(at);
  await t.enqueue(sendWorkNotificationsJob, {});
  await t.runJobs();
}

beforeAll(async () => {
  t = await startTestHarness({ jobHandlers: (deps) => [...createJobHandlers(deps), demoHandler] });
});

afterAll(async () => {
  await t.close();
});

describe('同一人 5 分钟内的工作通知合并为一条', () => {
  it('10:20 与 10:22 两条渠道连接异常：10:24 还不发，10:25 每人合成一条（带对象与时间）', async () => {
    dingtalk().reset();
    const recipients = await notify(GMAIL_DOWN, '2026-09-11T10:20:00+08:00');
    // 11.4：管理员、客服主管（刘洋、周敏）
    expect(recipients).toHaveLength(2);
    await notify(SHOPIFY_DOWN, '2026-09-11T10:22:00+08:00');

    await sendAt('2026-09-11T10:24:59+08:00');
    expect(dingtalk().sent).toEqual([]);

    await sendAt('2026-09-11T10:25:00+08:00');
    const merged = [
      '【Forcome Support】2 条新通知',
      '· Gmail 连接异常：support@forcome.mx 连续 3 次失败，来信暂存（P18 · Gmail · 09-11 10:20）',
      '· Shopify Admin API 连接异常：forcome.com 连续 3 次失败（P18 · Shopify Admin API · 09-11 10:22）',
    ].join('\n');
    expect(dingtalk().sent.map((s) => [s.userIds, s.text])).toEqual(
      expect.arrayContaining([
        [['liuyang'], merged],
        [['zhoumin'], merged],
      ]),
    );
    expect(dingtalk().sent).toHaveLength(2);
    // 卡片：整体跳转的 action_card，几条合成一条时「打开」进主应用并展开铃铛面板（G10 ⑩）
    for (const sent of dingtalk().sent) {
      expect(sent.msg).toEqual({
        msgtype: 'action_card',
        action_card: {
          title: '【Forcome Support】2 条新通知',
          markdown: sent.card.markdown,
          single_title: '打开',
          single_url: dingtalkOpenLink(NOTIFICATION_PANEL_OPEN_PATH, FAKE_DINGTALK_LINK_SETTINGS),
        },
      });
    }

    // 发过的不再发
    await sendAt('2026-09-11T10:40:00+08:00');
    expect(dingtalk().sent).toHaveLength(2);

    // 窗口发出之后再来的一条另开一个 5 分钟窗口：第一条进来时开始计时，到点合成发出（2026-10-06 用户确认）
    await notify(GMAIL_DOWN, '2026-09-11T10:41:00+08:00');
    await sendAt('2026-09-11T10:45:59+08:00');
    expect(dingtalk().sent).toHaveLength(2);
    await sendAt('2026-09-11T10:46:00+08:00');
    expect(dingtalk().sent).toHaveLength(4);
    // 只有这一条：单条的写法，不是「N 条新通知」
    expect(
      dingtalk()
        .sent.slice(2)
        .map((s) => s.text.split('\n')[0]),
    ).toEqual(['【Forcome Support】Gmail 连接异常', '【Forcome Support】Gmail 连接异常']);
  });

  it('只有一条时单独成一条：标题、说明、对象与时间', async () => {
    dingtalk().reset();
    await notify(
      {
        type: 'unassigned_mail',
        title: '未归属店铺来信',
        body: 'Tom Harris · amz-ca2@forcome.com 未登记',
        object: { type: 'message', id: 'tom', label: 'P04 · 未归属店铺' },
      },
      '2026-09-11T11:00:00+08:00',
    );
    await sendAt('2026-09-11T11:05:00+08:00');
    // 11.4：未归属店铺来信只发客服主管
    expect(dingtalk().sent.map((s) => [s.userIds, s.text])).toEqual([
      [
        ['zhoumin'],
        [
          '【Forcome Support】未归属店铺来信',
          'Tom Harris · amz-ca2@forcome.com 未登记',
          'P04 · 未归属店铺 · 09-11 11:00',
        ].join('\n'),
      ],
    ]);
    // 只有一条：「打开」在钉钉里免登进该对象（主应用的 /open 按类型与对象跳转，PRD 11.4、D-29 ③）
    const [card] = dingtalk().sent;
    expect(card?.msg).toMatchObject({
      msgtype: 'action_card',
      action_card: { single_title: '打开' },
    });
    const url = new URL(card?.msg.msgtype === 'action_card' ? card.msg.action_card.single_url : '');
    expect(url.searchParams.get('redirect_url')).toBe(
      `${FAKE_DINGTALK_LINK_SETTINGS.appBaseUrl}${notificationOpenPath('unassigned_mail', {
        type: 'message',
        id: 'tom',
      })}`,
    );
  });

  it('11.4 渠道只有站内的类型不发钉钉（渠道连接恢复）', async () => {
    dingtalk().reset();
    await notify(
      {
        type: 'channel_recovered',
        title: 'Gmail 已恢复',
        body: 'support@forcome.mx 已重新连接，补拉 3 封来信',
        object: { type: 'channel', id: 'gmail', label: 'P18 · Gmail' },
      },
      '2026-09-11T12:00:00+08:00',
    );
    await sendAt('2026-09-11T12:10:00+08:00');
    expect(dingtalk().sent).toEqual([]);
  });

  it('发送失败的留着下一分钟再试；连续失败 5 次后不再重试', async () => {
    dingtalk().reset();
    await notify(GMAIL_DOWN, '2026-09-11T13:00:00+08:00');
    dingtalk().faults.failNext({ kind: 'error', status: 500 }, { operation: 'send', times: 2 });
    await sendAt('2026-09-11T13:05:00+08:00');
    expect(dingtalk().sent).toEqual([]);
    await sendAt('2026-09-11T13:06:00+08:00');
    expect(dingtalk().sent).toHaveLength(2);

    dingtalk().reset();
    await notify(GMAIL_DOWN, '2026-09-11T14:00:00+08:00');
    dingtalk().faults.failNext({ kind: 'timeout' }, { operation: 'send', times: 10 });
    for (let minute = 5; minute < 10; minute += 1) {
      await sendAt(`2026-09-11T14:0${minute}:00+08:00`);
    }
    const attempts = dingtalk().faults.calls.filter((call) => call === 'send').length;
    // 两个人，各试 5 次
    expect(attempts).toBe(10);
    await sendAt('2026-09-11T14:20:00+08:00');
    expect(dingtalk().faults.calls.filter((call) => call === 'send').length).toBe(attempts);
    expect(dingtalk().sent).toEqual([]);
  });

  it('历史回放里不排工作通知（同站内通知，规格「历史导入与切换」）', async () => {
    dingtalk().reset();
    t.clock.set('2026-09-11T15:00:00+08:00');
    await t.enqueue(demoJob, {});
    await t.runJobs({ replay: true });
    await sendAt('2026-09-11T15:10:00+08:00');
    expect(dingtalk().sent).toEqual([]);
  });
});

/*
 * 合并规则（待办 59；PRD 11.4「钉钉工作通知」：同一接收人的第一条进来后等满 5 分钟再发，这 5 分钟内又有的合成一条；
 * ADR 0010「钉钉通知」：超出长度上限截掉后面的，末行写还有几条）。PRD 11.4 没有任何类型写「立即发、不等合并」（安全事故也是
 * 「站内 + 钉钉工作通知」），所以全部类型一律合并，含 11.4 里只发钉钉的两种（销售对接人摘要、生产厂任务）。
 * 这里用自己新建的成员，直接经 core 的 sendNotification 投递（当作选好人的 org，选人另见 notify-by-rule.int.test.ts），
 * 时刻全由手动时钟给出。
 */
describe('合并规则：同一人 5 分钟窗口（手动时钟）', () => {
  const DIRECT = getDemoFixture().stores.find((s) => s.name === 'Forcome Direct')!.id;
  let serial = 0;

  interface Person {
    readonly id: string;
    readonly dingtalkUserId: string;
  }

  async function person(): Promise<Person> {
    serial += 1;
    const dingtalkUserId = `merge-user-${serial}`;
    const id = await t.addMember({
      name: `合并${serial}`,
      dept: 'FSH / 客服部',
      roles: ['supervisor'],
      allStores: true,
      dingtalkUserId,
    });
    return { id, dingtalkUserId };
  }

  /** 在某个时刻按 11.4 的渠道投递一条通知给这些人（标题写类型与序号，说明写时刻，便于断言先后） */
  async function deliver(
    at: string,
    people: readonly Person[],
    title: string,
    type: NotificationType = 'sla_breached',
  ): Promise<void> {
    t.clock.set(at);
    const { inApp, dingtalk: viaDingtalk, storeScoped } = notificationTypeDefinitions[type];
    const object = { type: 'ticket' as const, id: `T-${title}`, label: `T-${title}` };
    await transaction(t.runtime, (tx) =>
      sendNotification(tx, {
        type,
        recipients: people.map((p) => ({
          memberId: p.id,
          reason: 'assignee' as const,
          dingtalkUserId: p.dingtalkUserId,
          opensObject: true,
        })),
        channels: { inApp, dingtalk: viaDingtalk },
        payload: {
          title,
          body: '',
          object,
          storeId: storeScoped ? DIRECT : null,
          openUrl: inApp ? notificationOpenPath(type, object) : null,
        },
      }),
    );
  }

  /** 发给这个人的卡片（按先后），每张卡片按行拆开 */
  const cardsOf = (p: Person): string[][] =>
    dingtalk()
      .sent.filter((s: SentWorkNotification) => s.userIds.includes(p.dingtalkUserId))
      .map((s) => s.text.split('\n'));

  it('第一条进来后 4 分 59 秒内的合成一条；5 分钟整进来的另起一条，再等满 5 分钟单独发', async () => {
    const a = await person();
    await deliver('2026-09-12T10:00:00+08:00', [a], '第一条');
    await deliver('2026-09-12T10:04:59+08:00', [a], '第二条');
    await deliver('2026-09-12T10:05:00+08:00', [a], '第三条');

    await sendAt('2026-09-12T10:04:59+08:00');
    expect(cardsOf(a)).toEqual([]);

    await sendAt('2026-09-12T10:05:00+08:00');
    expect(cardsOf(a)).toEqual([
      [
        '【Forcome Support】2 条新通知',
        '· 第一条（T-第一条 · 09-12 10:00）',
        '· 第二条（T-第二条 · 09-12 10:04）',
      ],
    ]);

    // 5 分钟整进来的一条另开窗口：从它进来起再等满 5 分钟
    await sendAt('2026-09-12T10:09:59+08:00');
    expect(cardsOf(a)).toHaveLength(1);
    await sendAt('2026-09-12T10:10:00+08:00');
    expect(cardsOf(a)).toEqual([
      expect.anything(),
      ['【Forcome Support】第三条', 'T-第三条 · 09-12 10:05'],
    ]);
  });

  it('跨人不合并：各人按自己的第一条计时，卡片里只有发给自己的', async () => {
    const a = await person();
    const b = await person();
    await deliver('2026-09-12T11:00:00+08:00', [a], '只给甲');
    await deliver('2026-09-12T11:01:00+08:00', [b], '只给乙');
    await deliver('2026-09-12T11:02:00+08:00', [a, b], '两人都有');

    await sendAt('2026-09-12T11:05:00+08:00');
    expect(cardsOf(a)).toEqual([
      [
        '【Forcome Support】2 条新通知',
        '· 只给甲（T-只给甲 · 09-12 11:00）',
        '· 两人都有（T-两人都有 · 09-12 11:02）',
      ],
    ]);
    // 乙的第一条 11:01 进来，11:06 才满 5 分钟
    expect(cardsOf(b)).toEqual([]);
    await sendAt('2026-09-12T11:06:00+08:00');
    expect(cardsOf(b)).toEqual([
      [
        '【Forcome Support】2 条新通知',
        '· 只给乙（T-只给乙 · 09-12 11:01）',
        '· 两人都有（T-两人都有 · 09-12 11:02）',
      ],
    ]);
    expect(cardsOf(a)).toHaveLength(1);
  });

  it('发送任务停过一阵、同一人积压了几个窗口：按窗口分条发出，不并成一条', async () => {
    const a = await person();
    await deliver('2026-09-12T12:00:00+08:00', [a], '窗口一甲');
    await deliver('2026-09-12T12:03:00+08:00', [a], '窗口一乙');
    await deliver('2026-09-12T12:06:00+08:00', [a], '窗口二');
    await deliver('2026-09-12T12:12:00+08:00', [a], '窗口三');

    await sendAt('2026-09-12T12:20:00+08:00');
    expect(cardsOf(a)).toEqual([
      [
        '【Forcome Support】2 条新通知',
        '· 窗口一甲（T-窗口一甲 · 09-12 12:00）',
        '· 窗口一乙（T-窗口一乙 · 09-12 12:03）',
      ],
      ['【Forcome Support】窗口二', 'T-窗口二 · 09-12 12:06'],
      ['【Forcome Support】窗口三', 'T-窗口三 · 09-12 12:12'],
    ]);
  });

  it('超出钉钉的长度上限：截掉后面的，末行写还有几条；整条消息不超过 2048 字节（ADR 0010）', async () => {
    const a = await person();
    for (let i = 1; i <= 40; i += 1) {
      const second = String(i - 1).padStart(2, '0');
      await deliver(
        `2026-09-12T13:00:${second}+08:00`,
        [a],
        `第 ${i} 条 · ${'很长的标题'.repeat(4)}`,
      );
    }
    await sendAt('2026-09-12T13:05:00+08:00');
    const sent = dingtalk().sent.filter((s) => s.userIds.includes(a.dingtalkUserId));
    expect(sent).toHaveLength(1);
    const [card] = sent;
    const lines = card!.text.split('\n');
    expect(lines[0]).toBe('【Forcome Support】40 条新通知');
    const shown = lines.filter((line) => line.startsWith('· 第 ')).length;
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(40);
    expect(lines.at(-1)).toBe(`· 另有 ${40 - shown} 条，请在系统里查看`);
    // 整条消息（标题、正文、「打开」链接按上限 500 字符、消息外壳）不超过钉钉的 2048 字节
    expect(
      Buffer.byteLength(card!.card.title, 'utf8') +
        Buffer.byteLength(card!.card.markdown, 'utf8') +
        500 +
        160,
    ).toBeLessThanOrEqual(2048);
    expect(card!.card.markdown.length).toBeLessThanOrEqual(1000);
  });

  it('11.4 渠道含钉钉工作通知的每一种类型都照样合并（含只发钉钉的销售对接人摘要与生产厂任务）', async () => {
    const viaDingtalk = notificationTypes.filter(
      (type) => notificationTypeDefinitions[type].dingtalk,
    );
    // 11.4：站内 + 钉钉的 20 种，只发钉钉的 2 种
    expect(viaDingtalk).toHaveLength(22);
    expect(viaDingtalk.filter((type) => !notificationTypeDefinitions[type].inApp)).toEqual([
      'wholesale_summary',
      'factory_task',
    ]);
    const a = await person();
    for (const [index, type] of viaDingtalk.entries()) {
      const second = String(index).padStart(2, '0');
      await deliver(`2026-09-12T14:00:${second}+08:00`, [a], type, type);
    }
    await sendAt('2026-09-12T14:04:59+08:00');
    expect(cardsOf(a)).toEqual([]);
    await sendAt('2026-09-12T14:05:00+08:00');
    const cards = cardsOf(a);
    expect(cards).toHaveLength(1);
    const [lines] = cards;
    expect(lines![0]).toBe(`【Forcome Support】${viaDingtalk.length} 条新通知`);
    const shown = lines!.filter((line) => line.startsWith('· ') && !line.startsWith('· 另有'));
    const more = lines!.at(-1)!.match(/^· 另有 (\d+) 条，请在系统里查看$/);
    expect(shown.length + Number(more?.[1] ?? 0)).toBe(viaDingtalk.length);
    // 按进来的先后列出
    expect(shown.map((line) => line.slice(2, line.indexOf('（')))).toEqual(
      viaDingtalk.slice(0, shown.length),
    );
  });

  it('只发钉钉的经 notifyByRule 同样合并：销售对接人 5 分钟内的两条摘要合成一条，不带「打开」', async () => {
    const contact = await person();
    await transaction(t.runtime, (tx) => writeTeamSettings(tx, { salesContactId: contact.id }));
    try {
      for (const [at, n] of [
        ['2026-09-12T15:00:00+08:00', '1'],
        ['2026-09-12T15:03:00+08:00', '2'],
      ] as const) {
        t.clock.set(at);
        await transaction(t.runtime, (tx) =>
          notifyByRule(
            tx,
            'wholesale_summary',
            { storeId: DIRECT },
            {
              title: `批发与合作摘要 ${n}`,
              body: 'Acme Corp · 询价 200 台',
              object: { type: 'ticket', id: `T-2026091${n}-0001`, label: `T-2026091${n}-0001` },
            },
          ),
        );
      }
      await sendAt('2026-09-12T15:05:00+08:00');
      const sent = dingtalk().sent.filter((s) => s.userIds.includes(contact.dingtalkUserId));
      expect(sent.map((s) => s.text.split('\n'))).toEqual([
        [
          '【Forcome Support】2 条新通知',
          '· 批发与合作摘要 1：Acme Corp · 询价 200 台（T-20260911-0001 · 09-12 15:00）',
          '· 批发与合作摘要 2：Acme Corp · 询价 200 台（T-20260912-0001 · 09-12 15:03）',
        ],
      ]);
      // 收件人不用主应用：没有「打开」，发的是普通 markdown 消息
      expect(sent[0]!.card.open).toBeNull();
      expect(sent[0]!.msg.msgtype).toBe('markdown');
    } finally {
      await transaction(t.runtime, (tx) => writeTeamSettings(tx, { salesContactId: null }));
    }
  });
});
