import { definePeriodicJob, defineScan } from '../core';

/*
 * knowledge 的后台任务定义（处理器在 jobs.ts；分开放，写条目的事务里要排它们，不互相引用）。时刻照规格 1.4、3.7 与 PRD 11.4。
 */

/** 每天 08:00：到期前 7 天提醒负责人，过期的置 expired（R-KB-02） */
export const expiryRemindersJob = definePeriodicJob('knowledge.expiry_reminders', {
  cron: '0 8 * * *',
});

/** 每天 09:30：各审核人的待审核汇总（11.4，19-13）；按天幂等，错过的那天不补 */
export const reviewDigestJob = definePeriodicJob('knowledge.review_digest', {
  cron: '30 9 * * *',
  businessDate: { unit: 'day', offset: 0, lookback: 0 },
});

/** 补算条目的嵌入：保存条目时排一次，另每 5 分钟扫描（嵌入失败时由它补） */
export const embedEntriesJob = defineScan('knowledge.embed_entries', '*/5 * * * *');
