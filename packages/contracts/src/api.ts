import { z } from 'zod';

/**
 * 接口的错误响应：error 是给前端判断用的错误码，message 是可以直接显示的中文说明。
 * 已有的错误码：unauthenticated（401 未登录）、session_expired（401 7 天无操作，会话已过期，G12）、
 * forbidden（403 没有这项能力，或数据不在店铺范围内 E-24）、login_denied（403 登录被拒，见 auth.ts）、member_mismatch（403 请求里点下时的
 * 成员与会话不一致，见下方 clientRequestFields）、undo_conflict（409 留痕迹的操作撤销不了，见 undoErrorCodes）、
 * invalid_request（400 参数不对；表单字段填错时另带 fields）、not_found（404）、optimistic_lock（409 乐观锁冲突，G7）、
 * http_error（框架抛出的其他 HTTP 错误）、internal（500）。
 */
export const apiErrorSchema = z.object({
  error: z.string(),
  message: z.string(),
  /**
   * 字段级错误（表单保存时，K8）：键为字段路径（如 name、mailboxes.2），值为写在字段下方的中文说明；
   * 前端把它们放到对应字段下方，并定位到第一个错误
   */
  fields: z.record(z.string(), z.string()).optional(),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

/**
 * 打开一个对象而它不在店铺范围内（403 forbidden，E-24 照常记越权审计）：另带对象所属店铺的名字，界面据此出 G7 数据范围横幅
 * （「工单属于店铺 forcome.mx。你的数据范围不含该店铺……」）。只带店铺名，不带对象的任何内容（合并期待办 05；目前 P05 工单详情用）
 */
export const outOfScopeErrorSchema = apiErrorSchema.extend({
  store: z.object({ name: z.string() }),
});
export type OutOfScopeError = z.infer<typeof outOfScopeErrorSchema>;

/**
 * 客户端提交类请求带的两项（规格 1.2、1.3 不留痕迹的撤销窗口，合并期待办 04）：前端生成的 request_id 与点下时的成员 id，放在请求体里
 * （离开页面时用 keepalive 发出，退用 sendBeacon 时带不了自定义头）。服务端对 (操作, request_id) 幂等——同一个 request_id 再来返回第一次的
 * 结果；成员与会话不一致时拒绝（403 member_mismatch），不拿别人的会话提交
 */
export const clientRequestFields = {
  requestId: z.uuid(),
  memberId: z.uuid(),
};

/** 不留痕迹与留痕迹两类撤销的错误码（接口 error 字段） */
export const undoErrorCodes = {
  /** 403：请求体里点下时的成员与会话的成员不一致（另一个标签页换了人登录） */
  memberMismatch: 'member_mismatch',
  /** 409：留痕迹的操作撤销不了——已 settle（对外的后续已发出），或对象之后又有了新的变化（规格 1.3 C-1） */
  undoConflict: 'undo_conflict',
} as const;

export const clientRequestMessages = {
  memberMismatch: '登录的成员已更换，这项操作没有提交',
} as const;
