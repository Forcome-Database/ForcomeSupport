import { REFERENCE_DRAFT_BADGE, REFERENCE_DRAFT_FOOTNOTE } from '@forcome/contracts';

/*
 * 风险工单参考草稿的界面文案（原型 TicketEscalated 横幅右侧、StatesInboxAI I29 ②；合并期待办 21），逐字取自画面本身，
 * reference-draft-copy.test.ts 读同名 .dc.html 核对。卡上的标记与底注在 contracts（服务端与界面同一份）。
 */
export const REFERENCE_DRAFT = {
  /** 横幅右侧：收起时「查看参考草稿 ›」，展开后「收起参考草稿 ⌄」 */
  view: '查看参考草稿',
  hide: '收起参考草稿',
  /** 卡头：「风险工单 · 仅供参考」红标、「✦ 参考草稿」、「09-10 11:16 生成 · 依据 来信、订单 … 与 2 条知识」 */
  badge: REFERENCE_DRAFT_BADGE,
  ai: '参考草稿',
  meta: (at: string, basis: string) => `${at} 生成 · ${basis}`,
  /** 卡底：「→ 采用到回复框」「⌄ 收起」与只读说明 */
  adopt: '采用到回复框',
  close: '收起',
  footnote: REFERENCE_DRAFT_FOOTNOTE,
} as const;
