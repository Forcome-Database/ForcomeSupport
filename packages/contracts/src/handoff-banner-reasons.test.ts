import { describe, expect, it } from 'vitest';
import { intentRuleHandsOff, intentRuleNote } from './analysis';
import { handoffBanner, type AiAttempt, type InboxHandoff } from './handoff-banner';

/*
 * 转人工原因横幅里分诊给出的几种（StatesInboxAI I29 ①）与 AI 未处理（StatesInbox I4 ①）；合并期待办 18。
 * 横幅的几种系统原因 R-AI-03：生产厂、其他供应商、无法处理的内容在第 15 张，风险信号在第 16 张。
 */

const base: InboxHandoff = {
  reason: 'intent_rule',
  sender: 'Sarah Mitchell',
  at: '2026-09-10T08:00:00.000Z', // 北京时间 09-10 16:00
  signals: [],
};

const primary = (outcome: AiAttempt['tried'][number]['outcome']) => ({
  model: 'deepseek-v4.1-flash',
  fallback: false,
  outcome,
});
const fallback = { model: 'gemini-3.5-flash', fallback: true, outcome: 'server_error' } as const;

describe('意图规则、无法识别意图、上线前来信（I29 ①）', () => {
  it('意图规则为转人工：标题写哪个意图（亚马逊），信息色（AC-AI-30）', () => {
    expect(handoffBanner({ ...base, note: intentRuleNote('review_feedback') })).toEqual({
      tone: 'info',
      title: '意图规则为转人工 · 评价与反馈（亚马逊）',
      detail: '亚马逊限制此类沟通，按规则转人工；Shopify 与直邮的同类来信为待审草稿',
    });
  });

  it('无法识别意图：写模型给「不确定」；没接上知识缺口，不写「已记入知识缺口」', () => {
    expect(handoffBanner({ ...base, reason: 'intent_unknown' })).toEqual({
      tone: 'info',
      title: '无法识别意图 · 已转人工',
      detail: '12 个意图都不适用，模型给「不确定」',
    });
  });

  it('上线前来信', () => {
    expect(handoffBanner({ ...base, reason: 'pre_launch' })).toEqual({
      tone: 'info',
      title: '上线前来信 · 已转人工',
      detail: '上线前到达、上线后补跑没有覆盖的来信',
    });
  });

  it('意图的规则只有评价与反馈在亚马逊转人工（PRD 7.3 表；AC-AI-30）', () => {
    expect(intentRuleHandsOff('review_feedback', 'amazon')).toBe(true);
    expect(intentRuleHandsOff('review_feedback', 'shopify')).toBe(false);
    expect(intentRuleHandsOff('review_feedback', 'email')).toBe(false);
    expect(intentRuleHandsOff('order_change', 'amazon')).toBe(false);
    expect(intentRuleHandsOff(null, 'amazon')).toBe(false);
  });

  it('检查不通过且置信度极低（I29 ①；PRD 5.2 第 2 条门槛 50%，只写门槛不写算出的数）：说明写没过的项', () => {
    expect(handoffBanner({ ...base, reason: 'check_failed', note: '「不越政策」' })).toEqual({
      tone: 'warning',
      title: '检查不通过且置信度极低 · 已转人工',
      detail:
        '回复检查「不越政策」改写一次后仍未通过，置信度低于 50% · 已记入知识缺口；可点「让 AI 起草」写一句要求再试',
    });
  });
});

describe('风险信号：模型给的片段对不上原文', () => {
  it('照样写命中，不写原文那一段（合并期待办 18）', () => {
    const banner = handoffBanner({
      ...base,
      reason: 'risk_signal',
      signals: [{ code: 'human_requested', excerpt: '', source: 'model' }],
    });
    expect(banner?.title).toBe('要求真人 · 已转人工');
    expect(banner?.detail).toBe('模型');
  });
});

describe('AI 未处理（StatesInbox I4 ①，E-03）', () => {
  const unprocessed = (attempts: AiAttempt[], since: string): InboxHandoff => ({
    ...base,
    reason: 'ai_unprocessed',
    ai: { attempts, since },
  });

  it('四次都没成：逐次写时刻与失败（原型逐字）', () => {
    const banner = handoffBanner(
      unprocessed(
        [
          { attempt: 1, at: '2026-09-10T08:02:00.000Z', tried: [primary('timeout')] },
          { attempt: 2, at: '2026-09-10T08:03:00.000Z', tried: [primary('timeout'), fallback] },
          { attempt: 3, at: '2026-09-10T08:07:00.000Z', tried: [primary('timeout'), fallback] },
          { attempt: 4, at: '2026-09-10T08:17:00.000Z', tried: [] },
        ],
        '2026-09-10T08:17:00.000Z',
      ),
    );
    expect(banner).toEqual({
      tone: 'warning',
      title: 'AI 未处理 · 已转人工',
      detail:
        '这封 09-10 16:00 来信起草 4 次都没有成功（16:02 超时；16:03 重试主模型、改用备用 gemini-3.5-flash 也失败；16:07、16:17 主备都不可用），16:17 起记为转人工。风险关键词已在收信时拦截，未命中。你没开始手写时，恢复后系统自动补出草稿。',
    });
  });

  it('主模型熔断打开、没有备用：都写主备都不可用；隔天的时刻带日期', () => {
    const banner = handoffBanner(
      unprocessed(
        [
          { attempt: 1, at: '2026-09-10T08:01:00.000Z', tried: [] },
          { attempt: 2, at: '2026-09-10T16:02:00.000Z', tried: [] },
        ],
        '2026-09-10T16:02:00.000Z',
      ),
    );
    expect(banner?.detail).toContain('起草 2 次都没有成功（16:01、09-11 00:02 主备都不可用）');
    expect(banner?.detail).toContain('，09-11 00:02 起记为转人工');
  });

  it('处理任务一次都没跑完、SLA 将到由看门狗转人工（ai.triage_watchdog ②）', () => {
    expect(handoffBanner(unprocessed([], '2026-09-11T06:10:00.000Z'))?.detail).toBe(
      '这封 09-10 16:00 来信还没有处理完、SLA 剩余已不足 2 小时，09-11 14:10 起记为转人工。你没开始手写时，恢复后系统自动补出草稿。',
    );
  });
});
