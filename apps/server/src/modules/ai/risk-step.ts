import type { RiskSignalHit } from '@forcome/contracts';
import {
  advisoryLock,
  recordAudit,
  SYSTEM_STORE_SCOPE,
  systemActor,
  transaction,
  type Runtime,
  type Tx,
} from '../core';
import { inboundIdsFromSender, listMessageSummaries } from '../channel';
import { notifyByRule } from '../org';
import { customerSpend } from '../order';
import {
  addSystemTag,
  countInjectionHits,
  getRepeatContactCount,
  messageForAi,
  recordRiskAnalysis,
  reopenedFromClosedBy,
  riskFactsOf,
  type TicketRiskFacts,
} from '../ticket';
import type {
  PipelineCompute,
  PipelineComputeContext,
  PipelineOutcome,
  PipelineRunView,
} from './pipeline';
import { loadRiskSignalConfig } from './risk-config';
import { RISK_KEYWORD_LIST_VERSION } from './risk-keywords';
import {
  assessRiskSignals,
  nextPriority,
  type RiskAssessment,
  type RiskInputs,
} from './risk-signals';
import { visibleReply } from './short-circuit';

/*
 * 代码风险信号接进流水线（规格 4.1 ②、4.0；合并期待办 16）：
 * - 计算 ①（withRiskSignals）：先备好前置快照（本封正文剥掉引用与签名、重复联系次数、订单金额与累计消费、K15 的当前值、关键词清单
 *   版本；只读），再按纯函数 assessRiskSignals 判，连同判定往下交给分诊（待办 18）：有没有命中都调一次分诊，记下意图、情绪、语言、
 *   紧急度与模型判的风险信号（口径 18 附件「规则短路清单」末两行），分诊给的判定已与这里取过并集。有命中的一律按 risk_signal 转人工，
 *   模型不可用时不等重试（关键词拦截不等模型，E-03、AC-AI-13）；没有命中照常往下，结果上带着这次的判定（重复联系 1 次升一级也要写回）。
 * - 提交段（commitRisk，已锁工单、三条前提都过）：写本封的命中与工单优先级（只升不降、从已关闭重开的按这封重算）、注入嫌疑；
 *   这封新命中的信号才做一次性的事（同一封来信重跑不重复）：安全事故打系统标签、记审计、通知客服主管与售后负责人（站内 + 钉钉，
 *   P20 另加的人）；疑似提示注入记审计「疑似提示注入」，同一发件人 24 小时内第 3 封时站内通知管理员一次；重复联系提醒客服主管。
 */

/** 计算 ① 的前置快照（风险信号那几项）与工单事实（提交段写通知要用） */
export async function loadRiskInputs(
  runtime: Runtime,
  run: Pick<PipelineRunView, 'ticketId' | 'messageId'>,
): Promise<{ readonly inputs: RiskInputs; readonly facts: TicketRiskFacts }> {
  const { db } = runtime;
  // 逐项取：计算段每个任务只占一个连接（流水线并发 4 + 2 不超过连接池的一半，M-07）
  const letter = await messageForAi(db, run.messageId);
  // 本封正文剥掉引用的往来邮件与签名：与 ① 短路同一个 visibleReply（全系统只这一处解析）；剥完为空（整封都像引用）时扫原文，
  // 免得漏判（① 短路要的是「剥完有没有字」，不回退，所以回退放在这里）
  const raw = letter?.body ?? '';
  const visible = visibleReply(raw);
  const facts = await riskFactsOf(db, run.ticketId);
  if (!facts) throw new Error(`工单 ${run.ticketId} 不在`);
  const config = await loadRiskSignalConfig(db);
  const repeatContactCount = await transaction(runtime, (tx) =>
    getRepeatContactCount(tx, run.ticketId),
  );
  const spend = await customerSpend(db, {
    order: facts.orderNumber ? { storeId: facts.storeId, orderNumber: facts.orderNumber } : null,
    orders: facts.customerOrders,
    emails: facts.identities,
  });
  return {
    facts,
    inputs: {
      body: visible.length > 0 ? visible : raw.trim(),
      repeatContactCount,
      orderAmountUsd: spend.orderUsd,
      lifetimeSpendUsd: spend.lifetimeUsd,
      spendUnavailable: spend.unavailable,
      config,
      keywordListVersion: RISK_KEYWORD_LIST_VERSION,
    },
  };
}

/** ② 之后的计算段（分诊、起草）：拿到代码风险信号的判定；结果上的 risk 是与模型取过并集的，不给即用代码的 */
export type RiskedCompute = (
  context: PipelineComputeContext,
  risk: RiskAssessment,
) => Promise<PipelineOutcome>;

/** 计算 ① 的代码风险信号：包在后面的计算段（分诊、起草）外面；有命中的不管后面给出什么，都按 risk_signal 转人工 */
export function withRiskSignals(next: RiskedCompute): PipelineCompute {
  return async (context) => {
    const code = await context.step('risk_signals', async () =>
      assessRiskSignals((await loadRiskInputs(context.runtime, context.run)).inputs),
    );
    const outcome = await next(context, code);
    const risk = outcome.risk ?? code;
    if (!risk.handoff) return { ...outcome, risk };
    // 后面的计算段已按风险转人工时，带着它起草的参考草稿（四类预先起草的信号，第 21 张）
    const reference =
      outcome.kind === 'handoff' && outcome.reason === 'risk_signal'
        ? outcome.reference
        : undefined;
    return {
      kind: 'handoff',
      reason: 'risk_signal',
      risk,
      ...(outcome.analysis ? { analysis: outcome.analysis } : {}),
      ...(reference ? { reference } : {}),
    };
  };
}

/** 运行记录结果里风险信号那一段（K15 的关闭影响与改阈值影响按它算，risk-config.ts） */
export function riskResultOf(risk: RiskAssessment): Record<string, unknown> {
  return {
    hits: risk.hits.map((hit) => hit.code),
    priority: risk.priority,
    bumped: risk.bumped,
    repeatContactCount: risk.repeatContactCount,
    amounts: { orderUsd: risk.orderAmountUsd, lifetimeUsd: risk.lifetimeSpendUsd },
    notes: risk.notes,
    keywordListVersion: risk.keywordListVersion,
  };
}

/** 通知的写法（PRD 11.4、原型 GlobalStates G10；注入那条协调者 2026-12-06 定） */
export const RISK_NOTICES = {
  safety: {
    title: (customer: string) => `安全事故 · ${customer}`,
    body: (excerpt: string) => `原文「${excerpt}」· 已转人工，优先级紧急，请指派负责人`,
  },
  repeat: {
    title: (count: number) => `重复联系 ${count} 次，已升为紧急`,
    body: (customer: string, count: number) => `${customer} · 结论性回复后第 ${count} 次来信`,
  },
  injection: {
    title: '疑似提示注入 · 同一发件人 24 小时内 3 次',
    body: (sender: string) => `${sender} 的 3 封来信都已转人工、不起草，原文片段已写入审计`,
  },
} as const;

/** 同一发件人 24 小时内第 3 次命中疑似提示注入时通知管理员（S-12、AC-AI-37） */
export const INJECTION_WINDOW_MS = 24 * 60 * 60 * 1000;
export const INJECTION_NOTICE_AT = 3;

/** 提交段：写风险信号与一次性的事（见文件头）；调用方已锁工单 */
export async function commitRisk(
  tx: Tx,
  run: Pick<PipelineRunView, 'id' | 'ticketId' | 'messageId'>,
  risk: RiskAssessment,
): Promise<void> {
  const facts = await riskFactsOf(tx.db, run.ticketId);
  if (!facts) throw new Error(`工单 ${run.ticketId} 不在`);
  const reopenedFromClosed = await reopenedFromClosedBy(tx.db, run.ticketId, run.messageId);
  const previous = await recordRiskAnalysis(tx, {
    ticketId: run.ticketId,
    messageId: run.messageId,
    runId: run.id,
    hits: risk.hits,
    priority: nextPriority({
      current: facts.priority,
      computed: risk.priority,
      reopenedFromClosed,
    }),
  });
  const seen = new Set((previous ?? []).map((hit) => hit.code));
  const fresh = risk.hits.filter((hit) => !seen.has(hit.code));
  for (const hit of fresh) {
    if (hit.code === 'safety_incident') await onSafetyIncident(tx, facts, hit);
    if (hit.code === 'injection_suspected') await onInjection(tx, facts, run.messageId, hit);
    if (hit.code === 'repeat_contact') await onRepeatContact(tx, facts, hit);
  }
}

async function onSafetyIncident(tx: Tx, facts: TicketRiskFacts, hit: RiskSignalHit) {
  await addSystemTag(tx, facts.ticketId, 'safety_incident');
  await recordAudit(tx, systemActor, {
    action: 'ticket.safety_incident',
    objectType: 'ticket',
    objectId: facts.ticketId,
    objectLabel: facts.number,
    storeId: facts.storeId,
    after: { signal: hit.code, excerpt: hit.excerpt, source: hit.source },
  });
  await notifyByRule(
    tx,
    'safety_incident',
    { storeId: facts.storeId },
    {
      title: RISK_NOTICES.safety.title(facts.customerName),
      body: RISK_NOTICES.safety.body(hit.excerpt),
      object: { type: 'ticket', id: facts.ticketId, label: facts.number },
    },
  );
}

async function onRepeatContact(tx: Tx, facts: TicketRiskFacts, hit: RiskSignalHit) {
  const count = hit.repeatCount ?? 2;
  await notifyByRule(
    tx,
    'repeat_contact_urgent',
    { storeId: facts.storeId },
    {
      title: RISK_NOTICES.repeat.title(count),
      body: RISK_NOTICES.repeat.body(facts.customerName, count),
      object: { type: 'ticket', id: facts.ticketId, label: facts.number },
    },
  );
}

async function onInjection(tx: Tx, facts: TicketRiskFacts, messageId: string, hit: RiskSignalHit) {
  const [letter] = await listMessageSummaries(tx.db, SYSTEM_STORE_SCOPE, [messageId]);
  if (!letter) return;
  const sender = letter.recognition?.sender.address ?? letter.from.address;
  const name = letter.recognition?.sender.name ?? letter.from.name;
  await recordAudit(tx, systemActor, {
    action: 'message.injection_suspected',
    objectType: 'message',
    objectId: messageId,
    objectLabel: name ? `${name} · ${sender}` : sender,
    storeId: facts.storeId,
    after: { sender, subject: letter.subject, excerpt: hit.excerpt },
  });
  // 同一发件人的计数串行（两张工单的来信同时提交时不会都数到 3 或都漏掉）；按到达时刻，从本封往前 24 小时起数（之后到的也算：
  // 晚到达的先提交时，早到的那封提交时补数到第 3 封）
  await advisoryLock(tx, `injection_suspected:${sender}`);
  const ids = await inboundIdsFromSender(tx.db, {
    address: sender,
    since: new Date(letter.receivedAt.getTime() - INJECTION_WINDOW_MS),
  });
  if ((await countInjectionHits(tx.db, ids)) !== INJECTION_NOTICE_AT) return;
  await notifyByRule(
    tx,
    'injection_suspected',
    {},
    {
      title: RISK_NOTICES.injection.title,
      body: RISK_NOTICES.injection.body(sender),
      object: { type: 'sender', id: sender, label: sender },
    },
  );
}
