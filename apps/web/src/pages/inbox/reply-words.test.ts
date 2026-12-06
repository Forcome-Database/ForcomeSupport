import type { ComposerOutbound, MyOutbound, ReplyCheckResult } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import {
  checkedSendBlock,
  checkSummary,
  clockWords,
  dayClockWords,
  outboundStatusWords,
  outboxReason,
  secondsUntil,
  sendOutcomeToast,
  sendStateOf,
  sendStatusBox,
} from './reply-words';

/*
 * 回复框拼的句子（合并期待办 10）：I6 与 G7 的时刻、底栏的发信状态行（09 的状态名）、I31 ③ 的计数与「发送」能不能点；
 * I5 发送失败的情形、状态框与离开页面后的浮层（待办 11，原型 StatesInbox I5 ①–⑤ 的示例：Sarah Mitchell、李婷）。
 */

/** 演示时刻 09-11 10:20（北京时间） */
const NOW = new Date('2026-09-11T02:20:00Z');

const LI_TING = { id: '00000000-0000-7000-8000-000000000001', name: '李婷' };

const outbound = (patch: Partial<ComposerOutbound>): ComposerOutbound => ({
  id: '00000000-0000-7000-8000-0000000000a1',
  status: 'sent',
  submittedAt: '2026-09-11T02:21:00Z',
  outbox: false,
  bounced: false,
  mailbox: 'amz-direct@forcome.com',
  sender: LI_TING,
  customer: 'Sarah Mitchell',
  body: null,
  attempts: 1,
  attemptTimes: ['2026-09-11T02:21:00Z'],
  nextAttemptAt: null,
  reason: null,
  permanent: false,
  remedy: null,
  changedAt: '2026-09-11T02:21:00Z',
  resultUnknownAt: null,
  queuePosition: null,
  mailboxDownSince: null,
  heldBy: null,
  ...patch,
});

const result = (
  statuses: Partial<Record<'facts' | 'policy' | 'channel' | 'language' | 'internal', string>>,
  modelAvailable = true,
): ReplyCheckResult => ({
  items: (['facts', 'policy', 'channel', 'language', 'internal'] as const).map((item) => ({
    item,
    status: (statuses[item] ?? 'passed') as ReplyCheckResult['items'][number]['status'],
    findings: [],
  })),
  modelAvailable,
  token: 't',
  expiresAt: '2026-09-11T02:30:00Z',
});

describe('时刻', () => {
  it('I6「10:12 开始编辑回复」：当天只写时分，不是当天写月-日', () => {
    expect(clockWords('2026-09-11T02:12:00Z', NOW)).toBe('10:12');
    expect(clockWords('2026-09-10T15:59:00Z', NOW)).toBe('09-10 23:59');
  });

  it('G7「09-11 10:18」：一律写月-日 时:分', () => {
    expect(dayClockWords('2026-09-11T02:18:00Z')).toBe('09-11 10:18');
  });
});

describe('底栏的发信状态行（09 的状态名）', () => {
  it('发送时刻 + 状态', () => {
    expect(outboundStatusWords(outbound({}), NOW)).toBe('10:21 发送 · 已发出');
    expect(outboundStatusWords(outbound({ status: 'sending' }), NOW)).toBe('10:21 发送 · 发送中');
    expect(outboundStatusWords(outbound({ status: 'failed' }), NOW)).toBe('10:21 发送 · 失败');
    expect(outboundStatusWords(outbound({ status: 'unknown' }), NOW)).toBe('10:21 发送 · 结果不明');
  });

  it('排队与待发队列分开写；客户又来信的写 I5 ⑤ 的标签，等邮箱同步的写「未发出」；退信优先', () => {
    expect(outboundStatusWords(outbound({ status: 'queued' }), NOW)).toBe('10:21 发送 · 排队');
    expect(outboundStatusWords(outbound({ status: 'queued', outbox: true }), NOW)).toBe(
      '10:21 发送 · 待发队列',
    );
    expect(outboundStatusWords(outbound({ status: 'held_new_inbound' }), NOW)).toBe(
      '10:21 发送 · 未发出 · 客户又来信',
    );
    expect(outboundStatusWords(outbound({ status: 'held_unsynced' }), NOW)).toBe(
      '10:21 发送 · 未发出',
    );
    expect(outboundStatusWords(outbound({ bounced: true }), NOW)).toBe('10:21 发送 · 退信');
  });

  it('不是当天发的带月-日', () => {
    expect(outboundStatusWords(outbound({ submittedAt: '2026-09-10T08:00:00Z' }), NOW)).toBe(
      '09-10 16:00 发送 · 已发出',
    );
  });
});

describe('I31 ③ 的计数与「发送」能不能点', () => {
  it('计数：规则项 3 / 3 通过 · 模型项 n 项可疑', () => {
    expect(checkSummary(result({ policy: 'suspicious' }))).toBe(
      '规则项 3 / 3 通过 · 模型项 1 项可疑',
    );
    expect(checkSummary(result({}))).toBe('规则项 3 / 3 通过 · 模型项 0 项可疑');
  });

  it('规则项不通过：不能发，原因写「改掉标红的句子后会重新检查」', () => {
    expect(checkedSendBlock(result({ language: 'failed' }), new Set())).toBe(
      '回复检查未通过：改掉标红的句子后会重新检查',
    );
  });

  it('模型项可疑：勾了才能发', () => {
    const suspicious = result({ policy: 'suspicious', facts: 'suspicious' });
    expect(checkedSendBlock(suspicious, new Set(['policy']))).toBe('勾选「我已核对」后可发送');
    expect(checkedSendBlock(suspicious, new Set(['policy', 'facts']))).toBeNull();
  });

  it('模型不可用：勾「我确认这封回复没有超出政策」才能发', () => {
    const unavailable = result({ facts: 'unavailable', policy: 'unavailable' }, false);
    expect(checkedSendBlock(unavailable, new Set())).toBe('勾选「我已核对」后可发送');
    expect(checkedSendBlock(unavailable, new Set(['policy']))).toBeNull();
  });

  it('都通过：能发', () => {
    expect(checkedSendBlock(result({}), new Set())).toBeNull();
  });
});

describe('I5 发送失败：底栏那封处在哪一种', () => {
  const body = 'Hi Sarah, …';
  it('① 排队且尝试过、有下次尝试时刻；② 待发队列；③ 失败；④ 结果不明', () => {
    const retrying = {
      status: 'queued',
      attempts: 1,
      nextAttemptAt: '2026-09-11T02:22:00Z',
    } as const;
    expect(sendStateOf(outbound(retrying), LI_TING.id)).toBe('retrying');
    expect(sendStateOf(outbound({ status: 'queued', outbox: true, attempts: 0 }), LI_TING.id)).toBe(
      'outbox',
    );
    expect(sendStateOf(outbound({ status: 'failed' }), LI_TING.id)).toBe('failed');
    expect(sendStateOf(outbound({ status: 'unknown' }), LI_TING.id)).toBe('unknown');
  });

  it('③ 里不可重试的失败（failed_permanent）单作一种：不给「立即重试」', () => {
    expect(sendStateOf(outbound({ status: 'failed', permanent: true }), LI_TING.id)).toBe(
      'permanent',
    );
  });

  it('刚提交（排队没尝试过）、发送中、已发出、退信、没有那封：照常写状态行', () => {
    expect(sendStateOf(outbound({ status: 'queued', attempts: 0 }), LI_TING.id)).toBeNull();
    expect(sendStateOf(outbound({ status: 'sending' }), LI_TING.id)).toBeNull();
    expect(sendStateOf(outbound({}), LI_TING.id)).toBeNull();
    expect(sendStateOf(outbound({ status: 'failed', bounced: true }), LI_TING.id)).toBeNull();
    expect(sendStateOf(null, LI_TING.id)).toBeNull();
  });

  it('⑤ 只给发送人（正文与拦下它的来信都在）；别人照常写状态行', () => {
    const held = outbound({
      status: 'held_new_inbound',
      body,
      heldBy: {
        messageId: '00000000-0000-7000-8000-0000000000b1',
        receivedAt: '2026-09-11T02:22:00Z',
      },
    });
    expect(sendStateOf(held, LI_TING.id)).toBe('held');
    expect(sendStateOf(held, '00000000-0000-7000-8000-000000000002')).toBeNull();
    expect(sendStateOf({ ...held, body: null }, LI_TING.id)).toBeNull();
  });
});

describe('I5 状态框（原型 ①–④ 的写法）', () => {
  it('① 10:21 发送失败：Gmail 返回错误（503）；第 1 / 3 次自动重试', () => {
    const box = sendStatusBox(
      'retrying',
      outbound({
        status: 'queued',
        attempts: 1,
        nextAttemptAt: '2026-09-11T02:22:00Z',
        reason: 'Gmail 返回错误（503）',
      }),
      'draft_review',
      NOW,
    );
    expect(box).toEqual({
      tone: 'bad',
      title: '10:21 发送失败：Gmail 返回错误（503）· 草稿已保留',
      detail: '第 1 / 3 次自动重试 · 工单仍为「待审草稿」，SLA 继续计时',
    });
  });

  it('② 10:31 已进待发队列：support@forcome.com 连接中断；本封排第 2；悬停写中断时刻', () => {
    const queued = outbound({
      status: 'queued',
      outbox: true,
      attempts: 0,
      attemptTimes: [],
      submittedAt: '2026-09-11T02:31:00Z',
      mailbox: 'support@forcome.com',
      queuePosition: 2,
      mailboxDownSince: '2026-09-11T02:24:00Z',
    });
    expect(sendStatusBox('outbox', queued, 'draft_review', NOW)).toEqual({
      tone: 'warn',
      title: '10:31 已进待发队列：support@forcome.com 连接中断 · 草稿已保留',
      detail: '恢复后按提交顺序自动发出，本封排第 2 · 工单仍为「待审草稿」，SLA 继续计时',
    });
    expect(outboxReason(queued, NOW)).toBe(
      'support@forcome.com 连接中断（10:24 起），邮箱恢复后按提交顺序自动发出',
    );
    expect(outboxReason({ ...queued, mailboxDownSince: null }, NOW)).toBe(
      'support@forcome.com 连接中断，邮箱恢复后按提交顺序自动发出',
    );
    expect(
      sendStatusBox('outbox', { ...queued, queuePosition: null }, 'awaiting_customer', NOW).detail,
    ).toBe('恢复后按提交顺序自动发出 · 工单仍为「等客户」，SLA 继续计时');
  });

  it('③ 10:42 发送失败：3 次自动重试均失败；10:22、10:27、10:42 各重试一次', () => {
    const failed = outbound({
      status: 'failed',
      attempts: 4,
      attemptTimes: [
        '2026-09-11T02:21:00Z',
        '2026-09-11T02:22:00Z',
        '2026-09-11T02:27:00Z',
        '2026-09-11T02:42:00Z',
      ],
      reason: 'Gmail 返回错误（503）',
    });
    expect(sendStatusBox('failed', failed, 'draft_review', NOW)).toEqual({
      tone: 'bad',
      title: '10:42 发送失败：3 次自动重试均失败 · 草稿已保留',
      detail: '10:22、10:27、10:42 各重试一次 · 已站内通知发送人 · SLA 继续计时',
    });
  });

  it('③ 没有重试过的失败（待办 11 之前、认不出种类的旧记录）：写原因与「不会自动重试」', () => {
    const rejected = outbound({ status: 'failed', reason: '163 企业邮箱 拒收（554）' });
    expect(sendStatusBox('failed', rejected, 'draft_review', NOW)).toEqual({
      tone: 'bad',
      title: '10:21 发送失败：163 企业邮箱 拒收（554）· 草稿已保留',
      detail: '不会自动重试 · 已站内通知发送人 · SLA 继续计时',
    });
  });

  it('不可重试的失败：标题写原因，第二行写怎么办（不写「立即重试」能做的事）', () => {
    const remedy = '请管理员在「设置 · 渠道与店铺」把这个邮箱加回店铺后，复制草稿重新发送';
    const gone = outbound({
      status: 'failed',
      permanent: true,
      reason: '发件邮箱已不在这个店铺里',
      remedy,
    });
    expect(sendStatusBox('permanent', gone, 'draft_review', NOW)).toEqual({
      tone: 'bad',
      title: '10:21 发送失败：发件邮箱已不在这个店铺里 · 草稿已保留',
      detail: remedy,
    });
  });

  it('④ 10:21 发送结果不明；Gmail 接口超时 · 10:23 在「已发送」里没有查到这封', () => {
    const unknown = outbound({
      status: 'unknown',
      reason: 'Gmail 接口超时',
      resultUnknownAt: '2026-09-11T02:21:00Z',
      changedAt: '2026-09-11T02:23:00Z',
    });
    expect(sendStatusBox('unknown', unknown, 'draft_review', NOW)).toEqual({
      tone: 'unknown',
      title: '10:21 发送结果不明：可能已经发出，系统无法确认',
      detail: 'Gmail 接口超时 · 10:23 在「已发送」里没有查到这封 · 不会自动重发 · 已站内通知发送人',
    });
    // 自动发送的（没有发送人）：通知的是负责人或客服主管，不写「已站内通知发送人」
    expect(sendStatusBox('unknown', { ...unknown, sender: null }, 'draft_review', NOW).detail).toBe(
      'Gmail 接口超时 · 10:23 在「已发送」里没有查到这封 · 不会自动重发',
    );
  });

  it('① 倒计时按服务端时刻算剩几秒，到点及以后为 0', () => {
    expect(secondsUntil('2026-09-11T02:20:48Z', NOW)).toBe(48);
    expect(secondsUntil('2026-09-11T02:20:47.200Z', NOW)).toBe(48);
    expect(secondsUntil('2026-09-11T02:19:00Z', NOW)).toBe(0);
    expect(secondsUntil(null, NOW)).toBe(0);
  });
});

describe('离开页面后的浮层', () => {
  const mine = (patch: Partial<MyOutbound>): MyOutbound => ({
    id: '00000000-0000-7000-8000-0000000000a1',
    ticketNumber: 'T-20260911-0001',
    customer: 'Sarah Mitchell',
    status: 'queued',
    outbox: false,
    attempts: 1,
    nextAttemptAt: '2026-09-11T02:22:00Z',
    reason: 'Gmail 返回错误（503）',
    permanent: false,
    remedy: null,
    ...patch,
  });

  it('① 失败等自动重试：每次尝试弹一次，带「立即重试」', () => {
    expect(sendOutcomeToast(mine({}))).toEqual({
      key: 'retrying-1',
      tone: 'error',
      title: '发送失败：Gmail 返回错误（503）',
      description: 'Sarah Mitchell · T-20260911-0001 · 草稿已保留，稍后自动重试',
      retry: true,
      terminal: false,
    });
    expect(sendOutcomeToast(mine({ attempts: 2 }))?.key).toBe('retrying-2');
  });

  it('③ 失败、④ 结果不明、⑤ 未发出：弹过就不再盯；只有失败带「立即重试」', () => {
    expect(
      sendOutcomeToast(mine({ status: 'failed', attempts: 4, nextAttemptAt: null })),
    ).toMatchObject({
      title: '发送失败：3 次自动重试均失败',
      description: 'Sarah Mitchell · T-20260911-0001 · 草稿已保留',
      retry: true,
      terminal: true,
    });
    expect(sendOutcomeToast(mine({ status: 'unknown', nextAttemptAt: null }))).toMatchObject({
      tone: 'warning',
      title: '发送结果不明：可能已经发出',
      retry: false,
      terminal: true,
    });
    expect(
      sendOutcomeToast(mine({ status: 'held_new_inbound', nextAttemptAt: null })),
    ).toMatchObject({
      tone: 'warning',
      title: '回复未发出 · 客户又来信',
      retry: false,
      terminal: true,
    });
  });

  it('不可重试的失败：不带「立即重试」，说明写怎么办', () => {
    const remedy =
      '开发测试环境只发往白名单里的地址；请管理员把收件人加进发信白名单后，复制草稿重新发送';
    expect(
      sendOutcomeToast(
        mine({
          status: 'failed',
          nextAttemptAt: null,
          reason: '收件人不在发信白名单里',
          permanent: true,
          remedy,
        }),
      ),
    ).toEqual({
      key: 'failed',
      tone: 'error',
      title: '发送失败：收件人不在发信白名单里',
      description: `Sarah Mitchell · T-20260911-0001 · ${remedy}`,
      retry: false,
      terminal: true,
    });
  });

  it('刚提交、待发队列（提交时已弹过）、发送中、已发出：不弹', () => {
    expect(sendOutcomeToast(mine({ attempts: 0 }))).toBeNull();
    expect(sendOutcomeToast(mine({ outbox: true }))).toBeNull();
    expect(sendOutcomeToast(mine({ status: 'sending' }))).toBeNull();
    expect(sendOutcomeToast(mine({ status: 'sent' }))).toBeNull();
  });
});
