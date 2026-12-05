/**
 * 开发占位页（待办 01；原型没有这个画面，见 prototype.md「当期没有原型的界面」）：导航的收件箱、审批、知识库三个入口在页面
 * 做出来之前落到这里，页面里只有一行「本页由待办 NN 实现」，不另做样式。收件箱的由待办 06 换成 P01，审批的由待办 23 换成 P15，
 * 知识库的由待办 20 换成 P16，待办 61 核对没有残留。
 */
export const PLACEHOLDER_TEXT = {
  inbox: '本页由待办 06 实现',
  approvals: '本页由待办 23 实现',
  knowledge: '本页由待办 20 实现',
} as const;

export function DevPlaceholderPage({ page }: { page: keyof typeof PLACEHOLDER_TEXT }) {
  return <p>{PLACEHOLDER_TEXT[page]}</p>;
}
