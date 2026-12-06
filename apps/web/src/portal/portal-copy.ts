/*
 * 公网入口（工厂工作台、手机审批，portal.html，待办 36）的界面文案。
 * - 「正在登录…」同主应用（G11 · G12 补充小样③，pages/login/login-copy.ts 的 SIGNING_IN）；
 * - 停用、没有角色照 G12 原文（标题与说明在 contracts，后端给出）；有角色但不对口照 G2「没有访问权限」（说明后端按能力矩阵算出）；
 * - 免登失败、不在钉钉里打开、登录已续期：原型没有这三张，文案是协调者 2026-12-05 定的（待办 36 Comments）。
 */

/** 免登进行中（同主应用） */
export const PORTAL_SIGNING_IN = '正在登录…';

/** 免登失败（取不到免登码、连不上钉钉、免登码重取一次仍失效、服务端没配 CorpId）：只此一种失败卡，不让用户看到「免登码」 */
export const PORTAL_LOGIN_FAILED = {
  title: '登录失败：暂时连不上钉钉',
  description: '请稍后重试；仍不行请联系管理员。',
  retry: '立即重试',
} as const;

/** 不在钉钉里打开（手机图标，没有按钮） */
export const PORTAL_NOT_IN_DINGTALK = {
  title: '请在钉钉里打开',
  description: '工厂工作台与手机审批只能在钉钉里打开：从钉钉工作台或钉钉通知卡片进入。',
} as const;

/** G2「没有访问权限」的标题（同主应用 components/forbidden.tsx；公网没有首页可回，不放「返回首页」） */
export const PORTAL_FORBIDDEN_TITLE = '没有访问权限';

/**
 * 会话过期后静默重新免登成功、但这次的写请求不能自动重发（不带 request_id）时的失败浮层（G5「<动作>失败：原因」）：
 * 原因「登录已续期」，下一步「请再提交一次」；页面与已填的内容原样保留
 */
export const SESSION_RENEWED = {
  reason: '登录已续期',
  description: '请再提交一次',
} as const;

/** 两组的开发占位页（同待办 01 的写法，prototype.md「当期没有原型的界面」）：由待办 37（P21）、42（AM1–AM8）换掉 */
export const PORTAL_PLACEHOLDER_TEXT = {
  factory: '本页由待办 37 实现',
  approve: '本页由待办 42 实现',
} as const;
