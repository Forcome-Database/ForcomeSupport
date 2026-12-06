import { createHash } from 'node:crypto';
import type { MailProvider } from '@forcome/contracts';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  defineEvent,
  isStale,
  readStoredFile,
  staleCondition,
  toMilliseconds,
  transaction,
  type DbExecutor,
  type Duration,
  type Runtime,
  type Tx,
} from '../core';
import { withCallContext } from './call-records';
import type { IntegrationClients, StoreClientSelection } from './clients';
import type { ClientDefinition } from './definition';
import {
  ConnectionLostError,
  ExternalCallFailedError,
  ExternalServiceError,
  ExternalTimeoutError,
} from './faults';
import {
  actionAttempt,
  actionSubjectTypes,
  type ActionAttemptStatus,
  type ActionSubjectType,
} from './schema';

/*
 * 统一动作框架（规格 1.2「外部写动作先记意图再调用」、3.2 runAction / reconcileAction；ADR 0009 修订第 7 片落地）。
 *
 * 一次 runAction：
 * 1. 新键：独立事务插入意图记录（submitting）并提交 → 调用适配器 → 另一个事务条件回写结果与外部回执。
 * 2. 同键再来（自动重试复用同一个键，1.2 S-18）：
 *    - 成功、等回执、不可重试的失败：直接返回存下的结果，不调用；
 *    - 可重试的失败：条件更新抢占（带读到的 updated_at），置回 submitting、tries + 1 后再调，同一时刻只有一个运行者在调；
 *    - submitting：最近一次活动没超过「调用超时 + 宽限」的是在路上，返回 in_progress，不调用、不对账；超过了才算死
 *      （调用前或回写前崩溃），条件更新抢占后先对账；
 *    - unknown：条件更新抢占（置回 submitting，别的运行者看到的就是在路上）后先对账；
 *    - accepted（只有 163 SMTP，第 09 张）：最近一次活动不满 ACCEPTED_RESUME_AFTER 的返回 in_progress（补写可能正在进行）；
 *      满了的条件更新抢占后调 action.completeAccepted 补写（APPEND），成功置 succeeded，失败留在 accepted 等下一次运行或发信的兜底。
 *    调用中先 markAccepted、之后补写没成功（抛错或返回失败）的，不回写失败（否则下次会把已被接受的信再发一遍），留在 accepted。
 * 3. 对账（action.reconcile）：查到按查到的写、返回，不再调用。查不到时：提交后不满 reconcileAfter 的不下结论（in_progress）；
 *    满了的，重做无害（redo = safe：改地址、取消、订单备注）同一个键再调一次，重做有损失（redo = lossy：退款、建售后出库单）
 *    记 unknown、needsReview 返回，不自动重提，由调用方（审批执行，第 26 张）转「核对后确认」；人工「确认未生效，重试」时换新键。
 * 4. 调用得到 unknown 后不当场对账：刚超时就查，可能查不到对方还在处理的请求；留给下一次运行（审批的重试或兜底扫描）。
 *
 * 错误 → 结果：没拿到响应（超时、断线、没有状态码的失败）→ unknown；429 → failed_retryable；5xx 按动作分——重做无害的
 * failed_retryable，重做有损失的 unknown（对方可能已执行：网关超时、执行后才出错），只有对方文档明确写「未处理」的错误码
 * （action.notProcessed）算 failed_retryable；其余外部错误（4xx、未配置、写操作守卫拦下）按 retryable 标记，默认 failed_permanent。
 * 非外部错误（程序错误）不回写，记录停在 submitting，判死后先对账。
 *
 * 回写一律条件更新（WHERE id、tries = n、status 还在 submitting / accepted / unknown）：确定的结果盖过并发对账写下的 unknown，
 * 不盖对账查到的结果。
 */

/** 风险等级（P22，ADR 0009 第三批修订）：只读、低风险、按发送方式、高风险 */
export type ActionRiskLevel = 'read_only' | 'low' | 'by_send_mode' | 'high';

/** 重做的后果（规格 1.2）：safe 重做无害，对账查不到可自动重提；lossy 重做会造成损失，查不到转人核对 */
export type ActionRedo = 'safe' | 'lossy';

/** 外部回执（feedId、补单号、Shopify 退款 id、Message-ID 等），存进意图记录 */
export type ActionReceipt = Readonly<Record<string, unknown>>;

/** 适配器一次调用的结果（也可以抛 faults.ts 的错误，由框架按上面的规则换成结果） */
export type ActionCallResult =
  | { readonly status: 'succeeded'; readonly receipt?: ActionReceipt }
  | { readonly status: 'pending'; readonly receipt: ActionReceipt }
  | { readonly status: 'failed_retryable'; readonly error: string }
  | {
      readonly status: 'failed_permanent';
      readonly error: string;
      /** 失败也可能有回执（积加缺货时的配货单号，第 34 张的取消清单要用；协调者 2026-12-05 答 Q2） */
      readonly receipt?: ActionReceipt;
    };

/** 对账查到的结果：成功、还在等回执、不可重试的失败 */
export type ReconcileFinding =
  | {
      readonly found: true;
      readonly result: Extract<
        ActionCallResult,
        { status: 'succeeded' | 'pending' | 'failed_permanent' }
      >;
    }
  | {
      readonly found: false;
      /**
       * 查不到时的线索（亚马逊退款的财务事件等，协调者过审第 3 条）：只给人看，不据此判成功；记进意图记录回执的 clues，
       * 第 26 张写进「核对后确认」清单
       */
      readonly clues?: readonly string[];
    };

/**
 * 店铺的一个进线邮箱的服务器配置（发信用，第 09 张）：Gmail 只有地址；163 企业邮箱另有 IMAP 与 SMTP 的服务器与端口。
 * 放在店铺上下文里、不放进动作输入：E-04 重试与待发队列可能拖几小时，期间管理员修好了服务器（E-02 的恢复办法），
 * 同一个幂等键的输入不能变（输入摘要），所以每次调用按当时的店铺配置取
 */
export interface ActionStoreMailbox {
  readonly address: string;
  readonly provider: MailProvider;
  readonly imapHost: string | null;
  readonly imapPort: number | null;
  readonly smtpHost: string | null;
  readonly smtpPort: number | null;
}

/** 适配器执行与对账时拿到的上下文 */
export interface ActionContext<C> {
  /** 按店铺配置选好的真实现或 Fake */
  readonly client: C;
  readonly store: {
    readonly id: string;
    readonly platformId: string | null;
    /** 店铺的进线邮箱（发信用）；店铺来源没给的为空 */
    readonly mailboxes: readonly ActionStoreMailbox[];
  };
  /**
   * 我们的幂等键。约定（协调者过审第 3 条，ADR 0009 修订第 7 片）：对方接口支持幂等键或外部参考号的，适配器把它写进去——
   * 积加补单的外部单号、Feeds 的 MessageId、Shopify 的 idempotency 参数或退款备注——对账才能按我们的键精确查，
   * 不靠「订单 + 金额 + 时间窗」去猜。对方不支持的，在适配器注释里写明对账靠什么字段（规格 6.1「按假设实现的行为」）。
   * 各平台具体用哪个字段归第 17、23 张落实
   */
  readonly idempotencyKey: string;
  /** 发起的成员；系统发起为 null */
  readonly actorId: string | null;
  /**
   * 163 SMTP 返回 250 后调用（第 09 张，规格 3.5、N-S11）：在独立事务里把意图记录置 accepted 并带上回执（Message-ID），
   * 再做 APPEND；别的动作用不到
   */
  readonly markAccepted: (receipt: ActionReceipt) => Promise<void>;
  /** 注入的时钟（对账按日期查对方列表时用；测试里是手动时钟） */
  readonly now: () => Date;
  /** 按内容哈希读附件卷里的文件（回复客户的内联图片，合并期待办 12）；别的动作用不到 */
  readonly readStoredFile: (contentHash: string) => Promise<Uint8Array>;
}

/** 对账时可参考的意图记录 */
export interface AttemptSnapshot {
  /** 最近一次调用开始的时刻（Feeds 的 getFeeds 按它往前 5 分钟起查，6.2） */
  readonly submittedAt: Date;
  readonly tries: number;
  /** 已有的外部回执（如提交后记下的 feedId）；没有为 null */
  readonly receipt: ActionReceipt | null;
}

/** 一个动作的定义（11.3 的 10 个动作各一个，随第 09、17、23 张加） */
export interface ActionDefinition<I, C> {
  /** 动作名，写进意图记录；同名动作只能登记一个 */
  readonly name: string;
  readonly riskLevel: ActionRiskLevel;
  readonly redo: ActionRedo;
  /**
   * 执行用的外部客户端：店铺级的按店铺配置选真实现或 Fake；全局的（积加、17TRACK，待办 23）按 CLIENT_MODE_<系统> 选。
   * 一个动作在两类店铺上落到不同的接口时，按平台各定义一个（`adapters.ts` 的 actionAdapterFor）
   */
  readonly client: ClientDefinition<C>;
  /** 输入的模式：请求摘要原样存它，所以不收凭证与令牌（凭证由真实现自己从运行配置或凭据保管取） */
  readonly input: z.ZodType<I>;
  /** 一次调用的上限（适配器的 HTTP 超时）：submitting 的最近一次活动超过「调用超时 + 宽限」才算死 */
  readonly callTimeout: Duration;
  /**
   * 提交后不满这个时长，对账查不到时不下「查不到」的结论（返回 in_progress）：SP-API Feeds、积加补单是异步受理的，
   * 刚提交就查可能还查不到。各动作的值按对方文档定，文档没写的先取保守值，记进对应待办的 Comments
   */
  readonly reconcileAfter: Duration;
  /** 重做有损失的动作：5xx 里对方文档明确写「未处理」的（返回 true 的按可重试，其余 5xx 按结果不明） */
  readonly notProcessed?: (error: ExternalCallFailedError) => boolean;
  /**
   * 对方按我们的幂等键去重、并保留一段时间（Shopify refundCreate 的 @idempotent 保留 24 小时；待办 23，协调者过审第 4 条）：
   * 首次提交起这段时间内，结果不明且对账查不到的，用同一个键再调一次（对方去重，重发无害），不转人工核对；过了保留期
   * 按 redo 走。动作的 redo 不因此改变（仍是 lossy：过了保留期、换新键都会造成损失）
   */
  readonly upstreamIdempotency?: { readonly retention: Duration };
  /** 调用一次（把我们的幂等键写进对方支持的字段） */
  execute(ctx: ActionContext<C>, input: I): Promise<ActionCallResult>;
  /** 对账：按我们的幂等键（或注释里写明的字段）查对方有没有执行过 */
  reconcile(ctx: ActionContext<C>, input: I, attempt: AttemptSnapshot): Promise<ReconcileFinding>;
  /**
   * 已接受（accepted）之后的补写（只有发信：163 SMTP 250 之后 APPEND 进「已发送」，规格 3.5 N-S11，第 09 张）：意图记录停在 accepted 时
   * 再运行（发信任务重排、发信看门狗）由框架调它；成功后置 succeeded（回执并上它返回的），抛错留在 accepted。要做成重复调用无害
   * （先查「已发送」有没有再补写）
   */
  completeAccepted?(
    ctx: ActionContext<C>,
    input: I,
    receipt: ActionReceipt | null,
  ): Promise<ActionReceipt | void>;
}

export type AnyActionDefinition = ActionDefinition<unknown, unknown>;

export function defineAction<I, C>(definition: ActionDefinition<I, C>): ActionDefinition<I, C> {
  return definition;
}

/** runAction 的结果：五种外部结果，加上 in_progress（同一个键正在被别的运行者调用或对账，或对账还不能下结论） */
export type ActionOutcome =
  'succeeded' | 'pending' | 'failed_retryable' | 'failed_permanent' | 'unknown' | 'in_progress';

export interface ActionRunResult {
  readonly attemptId: string;
  readonly outcome: ActionOutcome;
  readonly receipt: ActionReceipt | null;
  readonly error: string | null;
  /** 结果不明、对账查不到、重做有损失：不自动重提，调用方转「核对后确认」（5.1，第 26 张） */
  readonly needsReview: boolean;
  /** 这次运行有没有调用适配器的 execute（重放存下的结果、对账查到、在路上的都没有；写操作守卫拦下的调用了、但没有发出请求） */
  readonly called: boolean;
  /** 意图记录停在 accepted（163 SMTP 已接受、还没补写 APPEND，outcome 为 in_progress；第 09 张） */
  readonly accepted: boolean;
}

/** 意图记录的对象 */
export interface ActionSubject {
  readonly type: ActionSubjectType;
  readonly id: string;
}

export interface RunActionOptions {
  readonly idempotencyKey: string;
  readonly storeId: string;
  /** 发起的成员；系统发起为 null */
  readonly actorId: string | null;
  readonly subject: ActionSubject;
  readonly ticketId?: string | null;
}

/** 幂等键：审批项 id + 人工重试序号（1.2，S-18）。自动重试复用同一个键；人工「确认未生效，重试」序号加 1 */
export function approvalItemKey(itemId: string, manualRetrySeq: number): string {
  return `approval_item:${itemId}:${manualRetrySeq}`;
}

/** 幂等键：「发出后 · 不需审批」组的订单备注 = 发信记录 id + 行号（6.2） */
export function postSendKey(outboundId: string, line: number): string {
  return `post_send:${outboundId}:${line}`;
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * 交给对方的短参考号 FS-ref（待办 23，协调者过审）：「FS-」+ 幂等键 SHA-256 的前 20 位 base32（100 位，确定性）。
 * 积加的 sourceCode、Feeds 的 MerchantAdjustmentItemID、Shopify 备注与退款说明里写它（对方字段长度文档没写，用短形式）；
 * 完整键留在意图记录，人工核对时清单上显示 FS-ref
 */
export function fsRef(idempotencyKey: string): string {
  const digest = createHash('sha256').update(idempotencyKey).digest();
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of digest) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < 20) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    if (out.length >= 20) break;
  }
  return `FS-${out}`;
}

/** 同一个幂等键配了不同的动作或输入：调用方的编程错误 */
export class IdempotencyConflictError extends Error {
  override name = 'IdempotencyConflictError';
}

/** 意图记录对应的动作没有登记（reconcileAction 找不到对账办法） */
export class ActionNotRegisteredError extends Error {
  override name = 'ActionNotRegisteredError';
}

/** 动作执行要的店铺：选客户端的配置，发信另要进线邮箱的服务器配置 */
export type ActionStore = StoreClientSelection & {
  readonly id: string;
  readonly mailboxes?: readonly ActionStoreMailbox[];
};

/** 动作执行要的店铺（channel 的店铺配置，由组装根或 channel 注入：integration 不依赖 channel） */
export type ActionStoreSource = (db: DbExecutor, storeId: string) => Promise<ActionStore | null>;

/** submitting 判死的宽限：调用超时之外再等这么久（与 1.8 审批项等重试的宽限一致） */
export const ATTEMPT_STALE_GRACE: Duration = { minutes: 2 };

/**
 * accepted 的意图记录最近一次活动满这么久，再运行时才抢来补写（第 09 张）：markAccepted 之后同一次调用紧接着补写，一般几秒就完；
 * 发信任务在补写失败后 1 分钟重排，正好赶上
 */
export const ACCEPTED_RESUME_AFTER: Duration = { minutes: 1 };

/**
 * 领域事件「异步动作有了终态」（规格 3.2）：等回执（pending）的动作由 Feeds、积加的轮询（第 23 张）补写终态，
 * 或已接受（accepted）的发信补写 APPEND 后（第 09 张），与补写同一事务发出。订阅方 approval（回写审批项，第 26 张）、
 * aftersales（推进补单执行线，第 34 张）；没接上之前没有订阅方，只记日志
 */
export const actionSettledEvent = defineEvent(
  'integration.action_settled',
  z.object({
    attemptId: z.uuid(),
    action: z.string(),
    idempotencyKey: z.string(),
    subjectType: z.enum(actionSubjectTypes),
    subjectId: z.uuid(),
    /** unknown：异步回执说部分生效或结果说不清（Feeds FATAL、部分成功），第 26 张据此转「核对后确认」（协调者 2026-12-05 答 Q2） */
    status: z.enum(['succeeded', 'failed_permanent', 'unknown']),
  }),
);

/** 规范化的 JSON：对象的键排序，同一输入不因键的先后被当成「同键不同输入」 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalize(value));
}

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value instanceof Date) return value.toISOString();
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
        .map((key) => [key, normalize((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/** 像凭证的键：请求摘要原样存输入，动作的输入里不能有它们（凭证由真实现自己取） */
const SECRET_KEY =
  /token|secret|password|passwd|credential|authorization|api_?key|access_?key|auth_?code/i;

/** 输入里有像凭证的键时拒绝（编程错误，不写意图记录） */
export function assertNoSecrets(value: unknown, path = '输入'): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSecrets(item, `${path}[${index}]`));
    return;
  }
  if (value === null || typeof value !== 'object' || value instanceof Date) return;
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) {
      throw new Error(`${path}.${key}：动作的输入不能带凭证或令牌（请求摘要会原样存进意图记录）`);
    }
    assertNoSecrets(child, `${path}.${key}`);
  }
}

function digestOf(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

type AttemptRow = typeof actionAttempt.$inferSelect;

const TERMINAL: readonly ActionAttemptStatus[] = ['succeeded', 'failed_permanent'];
/** 回写时意图记录还可以是这几种状态（调用中、SMTP 已接受、被并发对账置成结果不明） */
const WRITABLE: readonly ActionAttemptStatus[] = ['submitting', 'accepted', 'unknown'];

function plus(a: Duration, b: Duration): Duration {
  return { milliseconds: toMilliseconds(a) + toMilliseconds(b) };
}

function stored(row: AttemptRow, needsReview = false): ActionRunResult {
  const outcome: ActionOutcome =
    row.status === 'submitting' || row.status === 'accepted' ? 'in_progress' : row.status;
  return {
    attemptId: row.id,
    outcome,
    receipt: row.receipt ?? null,
    error: row.lastError,
    needsReview,
    called: false,
    accepted: row.status === 'accepted',
  };
}

/** 一次调用的错误换成结果；不是外部错误的返回 null（不回写，记录停在 submitting） */
export function outcomeOfError(
  error: unknown,
  action: Pick<AnyActionDefinition, 'redo' | 'notProcessed'>,
): { status: 'failed_retryable' | 'failed_permanent' | 'unknown'; error: string } | null {
  if (!(error instanceof ExternalServiceError)) return null;
  const message = error.message;
  if (error instanceof ExternalTimeoutError || error instanceof ConnectionLostError) {
    return { status: 'unknown', error: message };
  }
  if (error instanceof ExternalCallFailedError) {
    if (error.status === null) return { status: 'unknown', error: message };
    if (error.status === 429) return { status: 'failed_retryable', error: message };
    if (error.status >= 500) {
      if (action.redo === 'safe' || action.notProcessed?.(error)) {
        return { status: 'failed_retryable', error: message };
      }
      return { status: 'unknown', error: message };
    }
  }
  return { status: error.retryable ? 'failed_retryable' : 'failed_permanent', error: message };
}

export interface ActionRunnerOptions {
  readonly runtime: Runtime;
  readonly clients: IntegrationClients;
  readonly stores: ActionStoreSource;
  /** 登记的动作（reconcileAction 按意图记录里的动作名找对账办法） */
  readonly actions: readonly AnyActionDefinition[];
}

/** 只读动作的结果（查订单、查物流、查库存）：查到的数据，或换成结果的错误 */
export type QueryResult =
  | { readonly ok: true; readonly data: ActionReceipt }
  | {
      readonly ok: false;
      readonly outcome: 'failed_retryable' | 'failed_permanent' | 'unknown';
      readonly error: string;
    };

export interface ActionRunner {
  /**
   * 执行只读动作（风险等级 read_only，协调者 2026-12-05 答 Q1）：同样按店铺选真实现或 Fake、同样翻译错误、写调用记录，
   * 不写意图记录——意图记录为写动作的幂等与对账，读没有审批项、发信记录这类对象。只收 read_only 的动作
   */
  query<I, C>(
    action: ActionDefinition<I, C>,
    input: I,
    options: { readonly storeId: string; readonly ticketId?: string | null },
  ): Promise<QueryResult>;
  runAction<I, C>(
    action: ActionDefinition<I, C>,
    input: I,
    options: RunActionOptions,
  ): Promise<ActionRunResult>;
  /**
   * 对账一条意图记录（规格 3.2）：抢到了才对账，查到就按查到的写；查不到只记「查不到」，不重提（重提只在 runAction 里，按 redo）。
   * 记录已有结果或正在被别人处理的，原样返回
   */
  reconcileAction(attemptId: string): Promise<ActionRunResult>;
}

/**
 * 停在 accepted、最近一次活动超过 limit 的意图记录（规格 1.8「意图记录 · accepted」，待办 11）：只读，按对象种类取，给对象所在模块的
 * 兜底扫描（channel.outbound_watchdog）找要补写的——扫描抢占的是它自己的对象（发信记录），重排执行任务，补写仍经 runAction
 */
export async function staleAcceptedAttempts(
  db: DbExecutor,
  subjectType: ActionSubjectType,
  limit: Duration,
  now: Date,
  max: number,
): Promise<{ readonly attemptId: string; readonly subjectId: string }[]> {
  const rows = await db
    .select({ attemptId: actionAttempt.id, subjectId: actionAttempt.subjectId })
    .from(actionAttempt)
    .where(
      and(
        eq(actionAttempt.subjectType, subjectType),
        eq(actionAttempt.status, 'accepted'),
        staleCondition(
          { lastActivityAt: actionAttempt.updatedAt },
          { pastNextAttempt: limit, sinceLastActivity: limit },
          now,
        ),
      ),
    )
    .orderBy(asc(actionAttempt.updatedAt))
    .limit(max);
  return rows;
}

/** 组装统一动作的运行者（审批执行、发信、发出后组在第 09、26 张经它调用） */
export function createActionRunner(options: ActionRunnerOptions): ActionRunner {
  const { runtime, clients } = options;
  const registry = new Map<string, AnyActionDefinition>();
  for (const action of options.actions) {
    if (registry.has(action.name)) throw new Error(`动作重复登记：${action.name}`);
    registry.set(action.name, action);
  }

  function registered<I, C>(action: ActionDefinition<I, C>): AnyActionDefinition {
    const found = registry.get(action.name);
    if (found !== (action as unknown as AnyActionDefinition)) {
      throw new ActionNotRegisteredError(`动作没有登记：${action.name}`);
    }
    return found;
  }

  async function read(key: string): Promise<AttemptRow | undefined> {
    const [row] = await runtime.db
      .select()
      .from(actionAttempt)
      .where(eq(actionAttempt.idempotencyKey, key));
    return row;
  }

  async function readById(id: string): Promise<AttemptRow | undefined> {
    const [row] = await runtime.db.select().from(actionAttempt).where(eq(actionAttempt.id, id));
    return row;
  }

  /** 条件更新：WHERE id 与读到的状态、tries、updated_at 都没变；返回更新后的行，没抢到为 null */
  async function claim(
    seen: AttemptRow,
    set: (now: Date) => Partial<typeof actionAttempt.$inferInsert>,
  ): Promise<AttemptRow | null> {
    return transaction(runtime, async (tx) => {
      const [row] = await tx.db
        .update(actionAttempt)
        .set({ ...set(tx.now), updatedAt: tx.now })
        .where(
          and(
            eq(actionAttempt.id, seen.id),
            eq(actionAttempt.status, seen.status),
            eq(actionAttempt.tries, seen.tries),
            eq(actionAttempt.updatedAt, seen.updatedAt),
          ),
        )
        .returning();
      return row ?? null;
    });
  }

  function contextFor<C>(
    action: ActionDefinition<unknown, C>,
    store: ActionStore,
    row: AttemptRow,
    onAccepted?: () => void,
  ): ActionContext<C> {
    return {
      client:
        action.client.scope === 'global'
          ? clients.global(action.client)
          : clients.forStore(action.client, store),
      store: {
        id: store.id,
        platformId: store.platformId ?? null,
        mailboxes: store.mailboxes ?? [],
      },
      idempotencyKey: row.idempotencyKey,
      actorId: row.actorId,
      markAccepted: async (receipt) => {
        await transaction(runtime, async (tx) => {
          await tx.db
            .update(actionAttempt)
            .set({ status: 'accepted', receipt: { ...receipt }, updatedAt: tx.now })
            .where(
              and(
                eq(actionAttempt.id, row.id),
                eq(actionAttempt.tries, row.tries),
                eq(actionAttempt.status, 'submitting'),
              ),
            );
        });
        onAccepted?.();
      },
      now: () => runtime.clock.now(),
      readStoredFile: (contentHash) => readStoredFile(runtime.attachmentDir, contentHash),
    };
  }

  function inContext<T>(row: AttemptRow, run: () => Promise<T>): Promise<T> {
    const action = registry.get(row.action);
    return withCallContext(
      {
        idempotencyKey: row.idempotencyKey,
        ticketId: row.ticketId,
        approvalItemId: row.subjectType === 'approval_item' ? row.subjectId : null,
        ...(action ? { callTimeoutMs: toMilliseconds(action.callTimeout) } : {}),
      },
      run,
    );
  }

  /** 调用一次并条件回写；回写没抢到（别人已写下结果）时返回存下的 */
  async function call(
    action: AnyActionDefinition,
    input: unknown,
    store: ActionStore,
    row: AttemptRow,
  ): Promise<ActionRunResult> {
    let result: ActionCallResult | { status: 'unknown'; error: string };
    let accepted = false;
    const ctx = contextFor(action, store, row, () => {
      accepted = true;
    });
    try {
      result = await inContext(row, () => action.execute(ctx, input));
    } catch (error) {
      const mapped = outcomeOfError(error, action);
      if (!mapped && !accepted) throw error;
      result = mapped ?? { status: 'unknown', error: String(error) };
    }
    if (accepted && result.status !== 'succeeded') {
      // 对方已接受、补写没成功：不回写失败，留在 accepted（再运行时 completeAccepted 补写）
      const current = await readById(row.id);
      if (!current) throw new Error(`意图记录不见了：${row.id}`);
      return { ...stored(current), called: true };
    }
    const written = await transaction(runtime, async (tx) => {
      const [updated] = await tx.db
        .update(actionAttempt)
        .set({
          status: result.status,
          receipt: 'receipt' in result && result.receipt ? { ...result.receipt } : undefined,
          lastError: 'error' in result ? result.error : null,
          completedAt: TERMINAL.includes(result.status) ? tx.now : null,
          updatedAt: tx.now,
        })
        .where(
          and(
            eq(actionAttempt.id, row.id),
            eq(actionAttempt.tries, row.tries),
            inArray(actionAttempt.status, WRITABLE),
          ),
        )
        .returning();
      return updated ?? null;
    });
    if (!written) {
      const current = await readById(row.id);
      if (!current) throw new Error(`意图记录不见了：${row.id}`);
      return { ...stored(current), called: true };
    }
    return { ...stored(written), called: true };
  }

  /** 已抢到（状态为 submitting、updated_at 为抢到的时刻）的记录：先对账，查不到按 redo 决定 */
  async function reconcileClaimed(
    action: AnyActionDefinition,
    input: unknown,
    store: ActionStore,
    row: AttemptRow,
    retry: boolean,
  ): Promise<ActionRunResult> {
    let finding: ReconcileFinding;
    try {
      finding = await inContext(row, () =>
        action.reconcile(contextFor(action, store, row), input, {
          submittedAt: row.submittedAt,
          tries: row.tries,
          receipt: row.receipt ?? null,
        }),
      );
    } catch (error) {
      if (!(error instanceof ExternalServiceError)) throw error;
      // 对账本身没查成：不下结论，留给下一次运行
      const back = await claim(row, () => ({
        status: 'unknown',
        lastError: `对账失败：${error.message}`,
      }));
      return back ? stored(back) : stored((await readById(row.id)) ?? row);
    }
    if (finding.found) {
      const result = finding.result;
      const written = await claim(row, (now) => ({
        status: result.status,
        receipt: 'receipt' in result && result.receipt ? { ...result.receipt } : row.receipt,
        lastError: 'error' in result ? result.error : row.lastError,
        completedAt: TERMINAL.includes(result.status) ? now : null,
        reconcileResult: 'found',
        reconciledAt: now,
      }));
      return written ? stored(written) : stored((await readById(row.id)) ?? row);
    }
    const now = runtime.clock.now();
    const waited = now.getTime() - row.submittedAt.getTime();
    if (waited < toMilliseconds(action.reconcileAfter)) {
      // 异步受理的平台刚提交时可能还查不到：不下「查不到」的结论
      const back = await claim(row, () => ({
        status: 'unknown',
        lastError: '对账没查到，提交不久、对方可能还在处理，暂不下结论',
      }));
      const current = back ?? (await readById(row.id)) ?? row;
      return { ...stored(current), outcome: back ? 'in_progress' : stored(current).outcome };
    }
    const retained =
      action.upstreamIdempotency !== undefined &&
      now.getTime() - row.createdAt.getTime() <
        toMilliseconds(action.upstreamIdempotency.retention);
    if ((action.redo === 'safe' || retained) && retry) {
      // 重做无害，或对方还留着这个键（同键重发由对方去重）：同一个键再调一次
      const again = await claim(row, (at) => ({
        status: 'submitting',
        tries: row.tries + 1,
        submittedAt: at,
        reconcileResult: 'not_found',
        reconciledAt: at,
      }));
      if (!again) return stored((await readById(row.id)) ?? row);
      return call(action, input, store, again);
    }
    const written = await claim(row, (at) => ({
      status: 'unknown',
      reconcileResult: 'not_found',
      reconciledAt: at,
      lastError: '结果不明，对账没查到',
      ...(finding.clues && finding.clues.length > 0
        ? { receipt: { ...row.receipt, clues: [...finding.clues] } }
        : {}),
    }));
    const current = written ?? (await readById(row.id)) ?? row;
    return stored(current, written !== null && action.redo === 'lossy');
  }

  /** 已抢到的 accepted 记录：补写，成功置 succeeded；外部错误留在 accepted（updated_at 已是抢到的时刻） */
  async function completeClaimed(
    action: AnyActionDefinition,
    input: unknown,
    store: ActionStore,
    row: AttemptRow,
  ): Promise<ActionRunResult> {
    let extra: ActionReceipt | void;
    try {
      extra = await inContext(row, () =>
        action.completeAccepted!(contextFor(action, store, row), input, row.receipt ?? null),
      );
    } catch (error) {
      if (!(error instanceof ExternalServiceError)) throw error;
      const back = await claim(row, () => ({ lastError: `补写失败：${error.message}` }));
      return stored(back ?? (await readById(row.id)) ?? row);
    }
    const written = await claim(row, (now) => ({
      status: 'succeeded',
      receipt: { ...row.receipt, ...extra },
      completedAt: now,
    }));
    return written ? stored(written) : stored((await readById(row.id)) ?? row);
  }

  async function storeOf(storeId: string) {
    const store = await options.stores(runtime.db, storeId);
    if (!store) throw new Error(`店铺不存在：${storeId}`);
    return store;
  }

  /** 同键已有的记录：决定返回存下的、在路上、抢来再调，还是抢来对账 */
  async function resume(
    action: AnyActionDefinition,
    input: unknown,
    store: ActionStore,
    row: AttemptRow,
    retry: boolean,
  ): Promise<ActionRunResult | 'lost'> {
    switch (row.status) {
      case 'succeeded':
      case 'pending':
      case 'failed_permanent':
        return stored(row);
      case 'accepted': {
        if (!action.completeAccepted) return stored(row);
        const due = isStale(
          { lastActivityAt: row.updatedAt },
          { pastNextAttempt: ACCEPTED_RESUME_AFTER, sinceLastActivity: ACCEPTED_RESUME_AFTER },
          runtime.clock.now(),
        );
        if (!due) return stored(row);
        const claimed = await claim(row, () => ({}));
        return claimed ? completeClaimed(action, input, store, claimed) : 'lost';
      }
      case 'failed_retryable': {
        if (!retry) return stored(row);
        const claimed = await claim(row, (now) => ({
          status: 'submitting',
          tries: row.tries + 1,
          submittedAt: now,
        }));
        return claimed ? call(action, input, store, claimed) : 'lost';
      }
      case 'submitting': {
        const stale = isStale(
          { lastActivityAt: row.updatedAt },
          {
            pastNextAttempt: ATTEMPT_STALE_GRACE,
            sinceLastActivity: plus(action.callTimeout, ATTEMPT_STALE_GRACE),
          },
          runtime.clock.now(),
        );
        // 没判死的是在路上：不调用、不对账
        if (!stale) return stored(row);
        const claimed = await claim(row, () => ({}));
        return claimed ? reconcileClaimed(action, input, store, claimed, retry) : 'lost';
      }
      case 'unknown': {
        const claimed = await claim(row, () => ({ status: 'submitting' }));
        return claimed ? reconcileClaimed(action, input, store, claimed, retry) : 'lost';
      }
    }
  }

  return {
    async query(definition, rawInput, run) {
      const action = registered(definition);
      if (action.riskLevel !== 'read_only') {
        throw new Error(`${action.name} 不是只读动作，用 runAction（先记意图再调用）`);
      }
      const input = definition.input.parse(rawInput);
      const store = await storeOf(run.storeId);
      const client =
        action.client.scope === 'global'
          ? clients.global(action.client)
          : clients.forStore(action.client, store);
      const context: ActionContext<unknown> = {
        client,
        store: {
          id: store.id,
          platformId: store.platformId ?? null,
          mailboxes: store.mailboxes ?? [],
        },
        idempotencyKey: `query:${action.name}`,
        actorId: null,
        markAccepted: () => Promise.reject(new Error('只读动作没有「已接受」')),
        now: () => runtime.clock.now(),
        readStoredFile: (contentHash) => readStoredFile(runtime.attachmentDir, contentHash),
      };
      try {
        const result = await withCallContext(
          {
            idempotencyKey: null,
            ticketId: run.ticketId ?? null,
            approvalItemId: null,
            callTimeoutMs: toMilliseconds(action.callTimeout),
          },
          () => action.execute(context, input),
        );
        if (result.status === 'succeeded') return { ok: true, data: result.receipt ?? {} };
        if (result.status === 'pending') return { ok: true, data: result.receipt };
        return { ok: false, outcome: result.status, error: result.error };
      } catch (error) {
        const mapped = outcomeOfError(error, action);
        if (!mapped) throw error;
        return { ok: false, outcome: mapped.status, error: mapped.error };
      }
    },

    async runAction(definition, rawInput, run) {
      const action = registered(definition);
      const input = definition.input.parse(rawInput);
      assertNoSecrets(input);
      const digest = digestOf(input);
      const store = await storeOf(run.storeId);
      // 抢占输给了别的运行者时重读一次再决定；连输几次的照当前状态返回
      for (let round = 0; round < 3; round += 1) {
        const inserted = await transaction(runtime, async (tx) => {
          const [row] = await tx.db
            .insert(actionAttempt)
            .values({
              idempotencyKey: run.idempotencyKey,
              action: action.name,
              subjectType: run.subject.type,
              subjectId: run.subject.id,
              storeId: run.storeId,
              ticketId: run.ticketId ?? null,
              actorId: run.actorId,
              request: JSON.parse(canonicalJson(input)) as unknown,
              inputDigest: digest,
              status: 'submitting',
              tries: 1,
              submittedAt: tx.now,
              createdAt: tx.now,
              updatedAt: tx.now,
            })
            .onConflictDoNothing({ target: actionAttempt.idempotencyKey })
            .returning();
          return row ?? null;
        });
        if (inserted) return call(action, input, store, inserted);
        const row = await read(run.idempotencyKey);
        if (!row) continue;
        if (row.action !== action.name || row.inputDigest !== digest) {
          throw new IdempotencyConflictError(
            `幂等键 ${run.idempotencyKey} 已用于别的动作或输入（${row.action}），同一个键只能对应一次请求`,
          );
        }
        const result = await resume(action, input, store, row, true);
        if (result !== 'lost') return result;
      }
      const current = await read(run.idempotencyKey);
      if (!current) throw new Error(`意图记录不见了：${run.idempotencyKey}`);
      return stored(current);
    },

    async reconcileAction(attemptId) {
      for (let round = 0; round < 3; round += 1) {
        const row = await readById(attemptId);
        if (!row) throw new Error(`意图记录不存在：${attemptId}`);
        const action = registry.get(row.action);
        if (!action) throw new ActionNotRegisteredError(`动作没有登记：${row.action}`);
        if (row.storeId === null) throw new Error(`意图记录没有店铺：${attemptId}`);
        const input = action.input.parse(row.request);
        const store = await storeOf(row.storeId);
        const result = await resume(action, input, store, row, false);
        if (result !== 'lost') return result;
      }
      const current = await readById(attemptId);
      if (!current) throw new Error(`意图记录不存在：${attemptId}`);
      return stored(current);
    },
  };
}

/**
 * 补写异步动作的终态（规格 3.2、1.8「意图记录 · pending / accepted」）：等回执的（Feeds、积加补单，第 23 张的轮询）或已接受的
 * （163 SMTP 补写 APPEND 后，第 09 张）在调用方的事务里条件更新为成功或不可重试的失败，同一事务发 integration.action_settled。
 * 回执说部分生效或说不清（Feeds FATAL、部分成功）的写 unknown，同样发事件（第 26 张转「核对后确认」）；失败也可带回执。
 * 记录已不在这两种状态（别的轮询或对账已经写了）返回 false、不发事件
 */
export async function settleAttempt(
  tx: Tx,
  attemptId: string,
  result:
    | { readonly status: 'succeeded'; readonly receipt?: ActionReceipt }
    | {
        readonly status: 'failed_permanent' | 'unknown';
        readonly error: string;
        readonly receipt?: ActionReceipt;
      },
): Promise<boolean> {
  const [row] = await tx.db
    .select()
    .from(actionAttempt)
    .where(eq(actionAttempt.id, attemptId))
    .for('update');
  if (!row || (row.status !== 'pending' && row.status !== 'accepted')) return false;
  await tx.db
    .update(actionAttempt)
    .set({
      status: result.status,
      receipt: result.receipt ? { ...row.receipt, ...result.receipt } : row.receipt,
      lastError: result.status === 'succeeded' ? row.lastError : result.error,
      // unknown 不是终态：交人核对（第 26 张转「核对后确认」），核对后再写
      completedAt: result.status === 'unknown' ? null : tx.now,
      updatedAt: tx.now,
    })
    .where(eq(actionAttempt.id, attemptId));
  await tx.publish(actionSettledEvent, {
    attemptId,
    action: row.action,
    idempotencyKey: row.idempotencyKey,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    status: result.status,
  });
  return true;
}
