import { describe, expect, it } from 'vitest';
import {
  adoptionFactor,
  confidenceOf,
  decideSendMode,
  recommendVersion,
  referenceDraftWanted,
  SEND_CONFIG_OFF,
  type SendConfigView,
  type SendModeInput,
} from './draft-decide';

/*
 * 起草之后的几个纯函数（规格 4.1 ③e ⑤、4.2 左列「置信度计算；发送方式五条」、R-SD-05；合并期待办 21）：计算 ② 调、提交段按当前值
 * 重判时调、4.7 到点时调（第 49 张），第 44 张的回归直接调。
 */

describe('置信度（R-SD-05）', () => {
  it('依据齐全度 × 采纳率因子 × 一致性系数，取整到百分数', () => {
    expect(
      confidenceOf({ completeness: 1, adoption: { samples: 0, adopted: 0 }, consistency: 1 }),
    ).toBe(100);
    expect(
      confidenceOf({
        completeness: 0.5,
        adoption: { samples: 100, adopted: 90 },
        consistency: 0.8,
      }),
    ).toBe(36);
    expect(
      confidenceOf({
        completeness: 2 / 3,
        adoption: { samples: 10, adopted: 1 },
        consistency: 0.64,
      }),
    ).toBe(43);
  });

  it('采纳率因子：近 30 天样本不到 50 封取 1', () => {
    expect(adoptionFactor({ samples: 49, adopted: 0 })).toBe(1);
    expect(adoptionFactor({ samples: 50, adopted: 40 })).toBe(0.8);
  });
});

describe('推荐版（recommendVersion，C-03）', () => {
  it('只有 1 版：就是它', () => {
    expect(recommendVersion([{ checkPassed: false, basisScore: 0 }])).toEqual({
      index: 0,
      reason: 'only_version',
    });
  });

  it('依次取检查全部通过的、依据齐全度高的、模型给出的顺序靠前的', () => {
    expect(
      recommendVersion([
        { checkPassed: false, basisScore: 1 },
        { checkPassed: true, basisScore: 0.5 },
        { checkPassed: false, basisScore: 1 },
      ]),
    ).toEqual({ index: 1, reason: 'checks_passed' });
    expect(
      recommendVersion([
        { checkPassed: true, basisScore: 0.5 },
        { checkPassed: true, basisScore: 1 },
        { checkPassed: false, basisScore: 1 },
      ]),
    ).toEqual({ index: 1, reason: 'basis' });
    expect(
      recommendVersion([
        { checkPassed: true, basisScore: 1 },
        { checkPassed: true, basisScore: 1 },
        { checkPassed: true, basisScore: 1 },
      ]),
    ).toEqual({ index: 0, reason: 'order' });
    expect(
      recommendVersion([
        { checkPassed: false, basisScore: 0.2 },
        { checkPassed: false, basisScore: 0.9 },
      ]),
    ).toEqual({ index: 1, reason: 'basis' });
  });
});

const full: SendConfigView = { ...SEND_CONFIG_OFF, mode: 'full', threshold: 80 };

/** 一封满足第 4 条的：意图全量、置信度够、依据齐全、检查全过、没有要人做的事 */
const eligible: SendModeInput = {
  handoff: null,
  source: 'pipeline',
  fallbackModel: false,
  confidence: 90,
  basisComplete: true,
  recommended: {
    label: 'A',
    failedItems: [],
    checksAllPassed: true,
    rewritten: false,
    commitment: false,
    approvalActions: [],
    afterSend: [],
  },
  intent: 'order_status',
  config: full,
  sd07: { negative: false, otherOpenTickets: false, repeatOnce: false },
  sd07Switches: { negative: true, otherOpenTickets: true, repeatOnce: true },
  injectionSuspected: false,
};

describe('发送方式五条（PRD 5.2，按顺序命中即停）', () => {
  it('第 1 条：转人工的原因在前，命中即停', () => {
    expect(decideSendMode({ ...eligible, handoff: 'risk_signal' })).toMatchObject({
      mode: 'handoff',
      rule: 1,
    });
  });

  it('第 2 条：改写一次后仍有未通过项且置信度低于 50% → 转人工「检查不通过且置信度极低」', () => {
    const failing = {
      ...eligible,
      confidence: 49,
      recommended: {
        ...eligible.recommended,
        failedItems: ['policy' as const],
        checksAllPassed: false,
        rewritten: true,
      },
    };
    expect(decideSendMode(failing)).toEqual({
      mode: 'handoff',
      rule: 2,
      reasons: ['check_failed_low_confidence'],
      recommended: null,
      failedItems: ['policy'],
    });
    // 置信度 50% 不转人工：落到第 5 条，理由写置信度不到阈值、检查没过
    expect(decideSendMode({ ...failing, confidence: 50 })).toMatchObject({
      mode: 'pending_review',
      rule: 5,
      reasons: ['below_threshold', 'check_not_passed'],
    });
  });

  it('第 3 条：推荐版带审批项（会产生现金支出）、或有承诺 → 待审草稿，理由写推荐版带了什么', () => {
    expect(
      decideSendMode({
        ...eligible,
        intent: 'not_received',
        config: SEND_CONFIG_OFF,
        recommended: { ...eligible.recommended, commitment: true, approvalActions: ['reship'] },
      }),
    ).toEqual({
      mode: 'pending_review',
      rule: 3,
      reasons: ['not_enabled', 'approval_items', 'cash_out'],
      recommended: { label: 'A', actions: ['reship'] },
      failedItems: [],
    });
    expect(
      decideSendMode({ ...eligible, recommended: { ...eligible.recommended, commitment: true } }),
    ).toMatchObject({ mode: 'pending_review', rule: 3, reasons: ['commitment'] });
  });

  it('第 4 条：全量、置信度到阈值、依据齐全、检查全过、没有要人做的事、不中 R-SD-07、不是备用模型 → 自动发送', () => {
    expect(decideSendMode(eligible)).toEqual({
      mode: 'auto_send',
      rule: 4,
      reasons: [],
      recommended: null,
      failedItems: [],
    });
    // 只带系统在发出时执行的事（转销售）不影响自动发送
    expect(
      decideSendMode({
        ...eligible,
        recommended: {
          ...eligible.recommended,
          afterSend: [{ action: 'transfer_sales', executor: 'system' }],
        },
      }).mode,
    ).toBe('auto_send');
  });

  it('第 4 条逐项不满足 → 第 5 条待审草稿，理由按 5.2 的顺序列出没满足的', () => {
    const cases: [Partial<SendModeInput>, string[]][] = [
      [{ config: SEND_CONFIG_OFF }, ['not_enabled']],
      [{ config: { ...full, mode: 'trial', trialSide: 'review' } }, ['trial_review_side']],
      [{ config: { ...full, paused: true } }, ['paused']],
      [{ config: { ...full, breaker: true } }, ['breaker']],
      [{ config: { ...full, storeDowngraded: true } }, ['store_downgraded']],
      [{ confidence: 79 }, ['below_threshold']],
      [{ basisComplete: false }, ['basis_incomplete']],
      [
        {
          recommended: {
            ...eligible.recommended,
            afterSend: [{ action: 'trace_request', executor: 'agent' }],
          },
        },
        ['human_after_send'],
      ],
      [
        { sd07: { negative: true, otherOpenTickets: true, repeatOnce: true } },
        ['sd07_negative', 'sd07_other_open', 'sd07_repeat_once'],
      ],
      [{ injectionSuspected: true }, ['injection_suspected']],
      [{ fallbackModel: true }, ['fallback_model']],
      [{ source: 'launch_rerun' }, ['launch_rerun']],
    ];
    for (const [patch, reasons] of cases) {
      expect(decideSendMode({ ...eligible, ...patch })).toMatchObject({
        mode: 'pending_review',
        rule: 5,
        reasons,
      });
    }
    // R-SD-07 的开关关掉了的条件不算
    expect(
      decideSendMode({
        ...eligible,
        sd07: { negative: true, otherOpenTickets: false, repeatOnce: false },
        sd07Switches: { negative: false, otherOpenTickets: true, repeatOnce: true },
      }).mode,
    ).toBe('auto_send');
    // 试运行落在自动一侧照常自动发送
    expect(
      decideSendMode({ ...eligible, config: { ...full, mode: 'trial', trialSide: 'auto' } }).mode,
    ).toBe('auto_send');
  });

  it('检查模型不可用（模型项记 unavailable）不算「检查全部通过」', () => {
    expect(
      decideSendMode({
        ...eligible,
        recommended: { ...eligible.recommended, checksAllPassed: false },
      }),
    ).toMatchObject({ mode: 'pending_review', reasons: ['check_not_passed'] });
  });

  it('风险工单的参考草稿：仍是转人工，永不自动发送', () => {
    expect(decideSendMode({ ...eligible, source: 'risk_ticket', handoff: 'risk_signal' })).toEqual({
      mode: 'handoff',
      rule: 1,
      reasons: ['risk_ticket'],
      recommended: null,
      failedItems: [],
    });
  });

  it('评价与反馈锁定（R-IN）：配置给了全量也不自动发送', () => {
    expect(decideSendMode({ ...eligible, intent: 'review_feedback' })).toMatchObject({
      mode: 'pending_review',
      reasons: ['not_enabled'],
    });
  });
});

describe('风险工单预先起草参考草稿（referenceDraftWanted，R-RS、K15）', () => {
  const ON = {
    platform_risk: true,
    repeat_contact: true,
    high_value: true,
    human_requested: true,
  } as const;

  it('命中四类之一且开关开着：起草一版参考草稿', () => {
    expect(referenceDraftWanted([{ code: 'platform_risk' }], ON)).toBe(true);
    expect(referenceDraftWanted([{ code: 'high_value' }, { code: 'repeat_contact' }], ON)).toBe(
      true,
    );
  });

  it('命中的那类开关关着不起草；另有一类开着的照样起草', () => {
    const off = { ...ON, platform_risk: false };
    expect(referenceDraftWanted([{ code: 'platform_risk' }], off)).toBe(false);
    expect(
      referenceDraftWanted([{ code: 'platform_risk' }, { code: 'human_requested' }], off),
    ).toBe(true);
  });

  it('命中安全事故、疑似提示注入、无法处理的内容的一律不起草；没命中风险信号也不起草', () => {
    expect(referenceDraftWanted([{ code: 'platform_risk' }, { code: 'safety_incident' }], ON)).toBe(
      false,
    );
    expect(referenceDraftWanted([{ code: 'injection_suspected' }], ON)).toBe(false);
    expect(referenceDraftWanted([{ code: 'unprocessable' }], ON)).toBe(false);
    expect(referenceDraftWanted([], ON)).toBe(false);
  });
});
