import { safetyTagMessages } from '@forcome/contracts';

/*
 * 系统标签「安全事故」的界面文案（合并期待办 16，协调者 2026-12-06 定；原型没有画去掉的弹窗与锁的悬停，登记在
 * docs/agents/prototype.md「当期没有原型的界面」）。
 */
export const SYSTEM_TAG = {
  /** 坐席看到的锁：悬停写原因 */
  locked: '系统标签，坐席不能去掉',
  /** 客服主管的 ×（读屏） */
  remove: (label: string) => `去掉系统标签「${label}」`,
  /** 去掉后的成功浮层 */
  removed: '已去掉系统标签「安全事故」',
  dialog: {
    title: '去掉系统标签「安全事故」？',
    description: '仅在误报时去掉；原因记入审计日志。',
    reason: '原因',
    reasonRequired: safetyTagMessages.reasonRequired,
    cancel: '取消',
    confirm: '去掉',
    /** 失败浮层「去掉标签失败：原因」 */
    action: '去掉标签',
  },
} as const;
