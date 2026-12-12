import {
  platformLabels,
  siteTimeZones,
  ticketChannelLabels,
  type Platform,
  type Site,
} from '@forcome/contracts';
import { SYSTEM_STORE_SCOPE, type DbExecutor } from '../core';
import { findOrderStore, listMessageAttachments } from '../channel';
import { conversationForAi, messageForAi, triageFactsOf, type AiMessage } from '../ticket';
import { loadInstructionsAt, type LetterInstructions } from './instruction-store';
import { visibleReply } from './short-circuit';

/*
 * 流水线各步提示词的 7 段上下文（规格 4.1 ③a、③e，ADR 0014；合并期待办 18）：这里备好各段的值，段的排法（哪些在 system、哪些在
 * user 的不可信段、时间放最后）在 prompts/context.ts。分诊用 ②③④⑥⑦；起草与检查（第 21 张）在 contextValues 上加 ⑤ 事实、知识等段，
 * 不另起一套。
 * - ② 店铺层、③ 意图层：代码与配置给的，同一个店铺的每封来信逐字相同（前缀缓存）；
 * - ④ 客户与工单：客户名、来信渠道、关联的订单号、最近 CONTEXT_MAX_HISTORY 封往来；更早的往来有摘要时带摘要（首封来信、还没有摘要时
 *   不等摘要，C-03）；
 * - ⑥ 本封来信：主题与正文（剥掉引用与签名，与 ① 短路、② 关键词扫描同一处 visibleReply）。附件只给类型与个数，不给文件名（客户
 *   能控制的）与内容；
 * - ⑦ 时间：来信到达时刻与此刻都写店铺时区的当地时间。
 */

/** ④ 里最多带几封往来 */
export const CONTEXT_MAX_HISTORY = 4;
/** 一封正文最多带这么多字 */
export const CONTEXT_MAX_BODY_CHARS = 8000;
const HISTORY_MAX_BODY_CHARS = 2000;

/** 一封来信的上下文：各步共用的快照 */
export interface LetterContext {
  readonly letter: {
    readonly subject: string;
    /** 剥掉引用与签名的正文；剥完为空（整封都像引用）时为原文 */
    readonly body: string;
    readonly receivedAt: Date;
    readonly channel: NonNullable<Awaited<ReturnType<typeof triageFactsOf>>>['channel'];
  };
  readonly store: {
    readonly id: string;
    readonly name: string;
    readonly platform: Platform;
    readonly site: Site;
  };
  readonly timeZone: string;
  readonly orderNumber: string | null;
  readonly customerName: string;
  readonly summary: string | null;
  /** 本封之前的往来（来信与我方回复，按先后） */
  readonly history: readonly AiMessage[];
  readonly attachments: readonly { readonly contentType: string }[];
  /**
   * 这次计算开始时该店铺生效的处理说明（P19 K21，合并期待办 43）：分诊与起草的意图层（③）与调用记录清单里用了哪些版本；
   * 同一次运行的分诊、起草、检查、改写都用这一份。取「当时生效的配置版本」（规格 4.0 计算段的输入），不按来信时刻截断：
   * 按来信时刻截断的只有事实（订单、知识、对话）；补跑或重起草的来信用主管此后发布的修正，可复现靠清单里的版本 id
   */
  readonly instructions: LetterInstructions;
}

/**
 * 读一封来信的上下文；来信、工单或店铺不在了（被清空的开发数据）为 null。
 * computeAt 是这次计算开始的时刻（处理说明取这一刻生效的版本）：流水线传运行记录的 computeStartedAt，坐席触发的起草传请求时刻
 * （都从 runtime 的时钟取，测试可控）
 */
export async function loadLetterContext(
  db: DbExecutor,
  run: { readonly ticketId: string; readonly messageId: string },
  computeAt: Date,
): Promise<LetterContext | null> {
  // 逐项取：计算段每个任务只占一个连接（M-07）
  const facts = await triageFactsOf(db, run);
  const message = await messageForAi(db, run.messageId);
  if (!facts || !message) return null;
  const store = await findOrderStore(db, SYSTEM_STORE_SCOPE, facts.storeId);
  if (!store) return null;
  const conversation = await conversationForAi(db, run.ticketId);
  const attachments = await listMessageAttachments(db, run.messageId);
  const instructions = await loadInstructionsAt(
    db,
    { id: store.id, name: store.name, platform: store.platform },
    computeAt,
  );
  const visible = visibleReply(message.body);
  return {
    letter: {
      subject: message.subject,
      body: visible.length > 0 ? visible : message.body.trim(),
      receivedAt: facts.receivedAt,
      channel: facts.channel,
    },
    store: { id: store.id, name: store.name, platform: store.platform, site: facts.site },
    timeZone: siteTimeZones[facts.site],
    orderNumber: facts.orderNumber,
    customerName: facts.customerName,
    summary: conversation?.summary ?? null,
    history: (conversation?.messages ?? []).filter(
      (m) => m.id !== run.messageId && m.receivedAt <= facts.receivedAt,
    ),
    attachments,
    instructions,
  };
}

/** 一个时刻在店铺时区的写法：「2026-09-10 04:00（星期四，America/New_York）」 */
export function localMoment(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)!.value;
  const weekday = new Intl.DateTimeFormat('zh-CN', { timeZone, weekday: 'long' }).format(at);
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}（${weekday}，${timeZone}）`;
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}……（以下省略）` : text;

/** 附件的类型与个数：「图片 2 个、视频 1 个」 */
function attachmentWords(attachments: LetterContext['attachments']): string {
  if (attachments.length === 0) return '没有';
  const kinds = [
    ['图片', (type: string) => type.startsWith('image/')],
    ['视频', (type: string) => type.startsWith('video/')],
    ['其他文件', (type: string) => !/^(image|video)\//.test(type)],
  ] as const;
  return kinds
    .map(
      ([label, is]) =>
        [label, attachments.filter((a) => is(a.contentType.toLowerCase())).length] as const,
    )
    .filter(([, count]) => count > 0)
    .map(([label, count]) => `${label} ${count} 个`)
    .join('、');
}

/** ④ 客户与工单 */
function ticketSegment(context: LetterContext): string {
  const recent = context.history.slice(-CONTEXT_MAX_HISTORY);
  const omitted = context.history.length - recent.length;
  const lines = [
    `客户：${context.customerName}`,
    `来信渠道：${ticketChannelLabels[context.letter.channel]}`,
    `订单号：${context.orderNumber ?? '没有关联订单'}`,
  ];
  if (omitted > 0 && context.summary) lines.push(`更早的往来（摘要）：${context.summary}`);
  if (recent.length === 0) return [...lines, '此前没有往来'].join('\n');
  const letters = recent.map((m) => {
    const who = m.direction === 'inbound' ? '客户' : '我方';
    const body = visibleReply(m.body) || m.body.trim();
    return `【${who} · ${localMoment(m.receivedAt, context.timeZone)}】\n主题：${m.subject}\n${clip(body, HISTORY_MAX_BODY_CHARS)}`;
  });
  return [...lines, `最近 ${recent.length} 封往来：`, letters.join('\n\n')].join('\n');
}

/** 各段的值（工具名由 promptFrom 给） */
export function contextValues(context: LetterContext, now: Date) {
  const { store, letter } = context;
  return {
    store_layer: `${store.name}（${platformLabels[store.platform]} ${store.site}）`,
    intent_layer: context.instructions.triageLayer,
    received_at: localMoment(letter.receivedAt, context.timeZone),
    attachments: attachmentWords(context.attachments),
    now: localMoment(now, context.timeZone),
    ticket: ticketSegment(context),
    letter: `主题：${letter.subject}\n\n${clip(letter.body, CONTEXT_MAX_BODY_CHARS)}`,
  };
}
