/*
 * 来信卡「并排 / 原文 / 译文」切换与 ✦ 中文译文栏的文案（R-LG-01；原型 Main、TicketEscalated 的来信卡，合并期待办 07）。
 * 逐字照原型，translation-copy.test.ts 直接读原型生成物核对。
 */

export const LETTER_VIEW_LABELS = {
  both: '并排',
  original: '原文',
  translation: '译文',
} as const;

/** ✦ 标注（原型 ai_stamp()）：「中文译文 · 11:15 生成 · 依据西班牙语原文」；原文语言没判出来时写「依据原文」 */
export const TRANSLATION_STAMP = {
  label: '中文译文',
  meta: (at: string, language: string) => `${at} 生成 · 依据${language}原文`,
  /** 草稿正文的译文（原型 StatesInboxAI I29 ②「11:16 生成 · 依据西班牙语」，合并期待办 21） */
  draftMeta: (at: string, language: string) => `${at} 生成 · 依据${language}`,
} as const;

/** 只给读屏器的说明 */
export const TRANSLATION_A11Y = {
  toggle: '来信的显示方式',
} as const;
