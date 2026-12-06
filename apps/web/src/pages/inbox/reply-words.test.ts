import type { ReplyCheckResult, ReplyComposer } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import {
  checkedSendBlock,
  checkSummary,
  clockWords,
  dayClockWords,
  outboundStatusWords,
} from './reply-words';

/*
 * 回复框拼的句子（合并期待办 10）：I6 与 G7 的时刻、底栏的发信状态行（09 的状态名）、I31 ③ 的计数与「发送」能不能点。
 */

/** 演示时刻 09-11 10:20（北京时间） */
const NOW = new Date('2026-09-11T02:20:00Z');

type LastOutbound = NonNullable<ReplyComposer['lastOutbound']>;
const outbound = (patch: Partial<LastOutbound>): LastOutbound => ({
  status: 'sent',
  submittedAt: '2026-09-11T02:21:00Z',
  outbox: false,
  bounced: false,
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

  it('排队与待发队列分开写；未发出的两种都写「未发出」；退信优先', () => {
    expect(outboundStatusWords(outbound({ status: 'queued' }), NOW)).toBe('10:21 发送 · 排队');
    expect(outboundStatusWords(outbound({ status: 'queued', outbox: true }), NOW)).toBe(
      '10:21 发送 · 待发队列',
    );
    expect(outboundStatusWords(outbound({ status: 'held_new_inbound' }), NOW)).toBe(
      '10:21 发送 · 未发出',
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
