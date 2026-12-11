import type { InboxHandoff, LetterAnalysis } from '@forcome/contracts';

/*
 * 测试用的分析结果（原型示例数据 design/spec/data.py AI_ANALYSIS、INTENT_FIX_DEMO 的三张工单与 I26 ③）：
 * analysis-words.test.ts、analysis-card.test.tsx 共用。只给测试用。
 */

/** P01 Sarah Mitchell（T-20260910-0192，原型 Main） */
export const SARAH_ANALYSIS: LetterAnalysis = {
  messageId: '00000000-0000-4000-8000-000000000192',
  at: '2026-09-10T16:00:00+08:00',
  basis: ['letter', 'order'],
  intent: 'not_received',
  modelIntent: 'not_received',
  correction: null,
  intentExcerpt: 'Is the package lost?',
  secondaryIntent: null,
  secondaryExcerpt: null,
  sentiment: 'negative',
  language: 'en',
  riskSignals: [],
  urgency: 'high',
  dueDate: '2026-09-15',
  dueExcerpt: 'before my road trip next Tuesday',
};

/** P02 Olivia Turner（T-20260911-0031，原型 TicketEmail） */
export const OLIVIA_ANALYSIS: LetterAnalysis = {
  messageId: '00000000-0000-4000-8000-000000000031',
  at: '2026-09-11T09:12:00+08:00',
  basis: ['letter', 'order'],
  intent: 'product_issue',
  modelIntent: 'product_issue',
  correction: null,
  intentExcerpt: 'after a few weeks the suction got really weak',
  secondaryIntent: null,
  secondaryExcerpt: null,
  sentiment: 'neutral',
  language: 'en',
  riskSignals: [],
  urgency: 'low',
  dueDate: null,
  dueExcerpt: null,
};

/** P03 Mateo Rivas（T-20260902-0071，原型 TicketEscalated） */
export const MATEO_ANALYSIS: LetterAnalysis = {
  messageId: '00000000-0000-4000-8000-000000000071',
  at: '2026-09-10T11:15:00+08:00',
  basis: ['letter', 'order'],
  intent: 'return_refund',
  modelIntent: 'return_refund',
  correction: null,
  intentExcerpt: 'Quiero que me devuelvan mi dinero',
  secondaryIntent: 'not_received',
  secondaryExcerpt: 'lleva más de una semana sin llegar',
  sentiment: 'negative',
  language: 'es',
  riskSignals: [
    {
      code: 'platform_risk',
      excerpt: 'dejar una reseña negativa',
      source: 'both',
      highlight: [0, 25],
      topic: '差评威胁',
    },
  ],
  urgency: 'low',
  dueDate: null,
  dueExcerpt: null,
};

export const MATEO_HANDOFF: InboxHandoff = {
  reason: 'risk_signal',
  sender: 'Mateo Rivas',
  at: '2026-09-10T11:15:00+08:00',
  signals: MATEO_ANALYSIS.riskSignals,
};

/** I26 ③ Emily Chen（T-20260910-0176）：模型判「购买咨询」，李婷 09:58 改成「产品咨询」 */
export const EMILY_CORRECTED: LetterAnalysis = {
  messageId: '00000000-0000-4000-8000-000000000176',
  at: '2026-09-10T11:49:00+08:00',
  basis: ['letter'],
  intent: 'product_inquiry',
  modelIntent: 'purchase_inquiry',
  correction: { by: '李婷', at: '2026-09-10T09:58:00+08:00' },
  intentExcerpt: 'Does the V2 fit a Tesla Model Y 12V socket?',
  secondaryIntent: null,
  secondaryExcerpt: null,
  sentiment: 'neutral',
  language: 'en',
  riskSignals: [],
  urgency: 'low',
  dueDate: null,
  dueExcerpt: null,
};
