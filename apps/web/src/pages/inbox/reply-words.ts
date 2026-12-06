import {
  acknowledgementsNeeded,
  replyCheckItemKinds,
  ruleCheckFailed,
  type ReplyCheckResult,
  type ReplyComposer,
} from '@forcome/contracts';
import { businessDayClock, formatLastInbound } from '@/lib/tickets';
import { CHECK, SENT } from './reply-copy';

/*
 * 回复框拼句子（合并期待办 10）：时刻、底栏的发信状态行、回复检查的计数与「发送」能不能点。纯函数，reply-words.test.ts 覆盖。
 */

/** I6 的「10:12 开始编辑回复」：当天只写时分，否则写「月-日 时:分」（北京时间，与 P04「最近来信」同一个写法） */
export function clockWords(iso: string, now: Date): string {
  return formatLastInbound(iso, now);
}

/** G7 的「09-11 10:18」：一律写「月-日 时:分」 */
export function dayClockWords(iso: string): string {
  const at = businessDayClock(new Date(iso));
  return `${at.day} ${at.clock}`;
}

/** 底栏的发信状态行「10:21 发送 · 已发出」（状态名用 09 的写法；第 11 张接上 I5 后改用 I5 的写法） */
export function outboundStatusWords(
  last: NonNullable<ReplyComposer['lastOutbound']>,
  now: Date,
): string {
  const { states } = SENT;
  let state: string;
  if (last.bounced) state = states.bounced;
  else if (last.status === 'queued') state = last.outbox ? states.outbox : states.queued;
  else if (last.status === 'held_new_inbound' || last.status === 'held_unsynced')
    state = states.held;
  else state = states[last.status];
  return SENT.status(clockWords(last.submittedAt, now), state);
}

/** I31 ③ 底栏右侧的计数「规则项 3 / 3 通过 · 模型项 1 项可疑」 */
export function checkSummary(result: ReplyCheckResult): string {
  const rules = result.items.filter((item) => replyCheckItemKinds[item.item] === 'rule');
  const passed = rules.filter((item) => item.status === 'passed').length;
  const suspicious = result.items.filter((item) => item.status === 'suspicious').length;
  return CHECK.summary(passed, rules.length, suspicious);
}

/** 检查过的这一版正文能不能发：规则项不通过不能发；要勾的没勾全不能发（返回置灰的原因，能发为 null） */
export function checkedSendBlock(
  result: ReplyCheckResult,
  acknowledged: ReadonlySet<string>,
): string | null {
  if (ruleCheckFailed(result)) return CHECK.failedReason;
  const missing = acknowledgementsNeeded(result).filter((item) => !acknowledged.has(item));
  return missing.length > 0 ? CHECK.needsAcknowledge : null;
}
