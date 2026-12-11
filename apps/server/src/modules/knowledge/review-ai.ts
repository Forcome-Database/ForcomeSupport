import type { FaqDraft } from '@forcome/contracts';

/** 待审核里 ✦ 起草的原稿（R-AI-01：生成时间与依据；改后通过也留着，K12「保留 AI 原稿」） */
export interface ReviewAiDraft {
  readonly title: string;
  readonly body: string;
  readonly at: string;
  /** 「依据 李婷发出的回复」的依据：来源工单、回信或缺口簇 */
  readonly basis: string;
  /** FAQ 候选：坐席改之前的 ✦ 问答 */
  readonly faq?: FaqDraft;
  /** 缺口起草：每周一系统自动起草的为 true，知识库负责人点的为 false */
  readonly automatic?: boolean;
}
