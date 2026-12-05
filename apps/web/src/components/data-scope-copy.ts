/*
 * G7 数据范围横幅的文案（原型 GlobalStates G7 第 4 个小样「数据范围」，合并期待办 05）：打开范围外的对象时用信息色横幅说明范围，
 * 不是错误。「联系管理员」不调钉钉 JSAPI，所有环境都出浮层写管理员与钉钉部门（协调者 2026-12-05；以后接上 dd.config 的待办
 * 再升级为打开钉钉单聊，见 ADR 0003 修订「第 4 片落地」）。
 */

export const DATA_SCOPE = {
  ticket: {
    title: '这张工单不在你的店铺范围内',
    /** contact 为 contracts 的 contactAdmins()：「联系管理员刘洋」 */
    description: (store: string, contact: string) =>
      `工单属于店铺 ${store}。你的数据范围不含该店铺，需要查看请${contact}开通。`,
  },
  contactAdmin: '联系管理员',
  /** 取不到管理员（接口失败、没有在职的管理员）时「联系管理员」置灰的悬停说明（原型没有画，待办 05 定） */
  noAdmin: '暂时取不到管理员，请稍后刷新页面再试',
} as const;

/** 「联系管理员」：有管理员时点开浮层的说明；取不到（null 或空）时置灰与悬停原因 */
export function contactAdminState(
  admins: readonly { name: string; dept: string }[] | null,
): { hint: string } | { disabledReason: string } {
  if (!admins || admins.length === 0) return { disabledReason: DATA_SCOPE.noAdmin };
  const names = admins.map((admin) => (admin.dept ? `${admin.name}（${admin.dept}）` : admin.name));
  return { hint: `请在钉钉里联系管理员${names.join('、')}` };
}
