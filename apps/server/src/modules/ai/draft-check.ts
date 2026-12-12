import {
  replyCheckItems,
  type DraftCheck,
  type DraftRewrite,
  type ReplyCheckFinding,
  type ReplyCheckItem,
  type ReplyCheckItemResult,
  type Site,
  type TicketChannel,
} from '@forcome/contracts';
import {
  checkChannelContent,
  checkInternal,
  checkLanguage,
  orderNumbersIn,
  REPLY_RULES_VERSION,
  type ProducerPattern,
} from './reply-rules';

/*
 * 流水线草稿的回复检查（规格 4.1 ④、4.2，PRD 7.5 R-CK、I31；合并期待办 21）。都是纯函数，计算 ② 调：
 * - 规则项由代码判，与坐席手写回复同一套（reply-rules.ts，规则版本 REPLY_RULES_VERSION）：渠道内容能力（含表情与电话号码，所有渠道都不写
 *   电话号码；亚马逊无链接与表情）、语言一致（另加西班牙语一律 usted：草稿是 AI 写的，手写回复不判这一条）、不泄露内部信息（生产厂、
 *   别的店铺的订单号、内部备注）。要读库的（生产厂邮箱、正文里可能出现的订单号在哪些店铺、白名单）在取数一步备好；
 * - 「事实有来源」的硬伤由代码核对依据标注给出（draft-basis.ts：编号不存在、值对不上、有可比对的值却没标、动作声明指向的动作行不存在），
 *   加上动作的前置条件与意图允许的动作；
 * - check 模型只判三项：不越政策（→ 不越政策）、未标注的事实或动作声明与时态（→ 事实有来源）。AI 草稿的模型项不过记 failed（要改写），
 *   不是手写回复的「可疑」；check 不可用时模型那几项记 unavailable，只跑规则项，坐席勾选确认（E-03、D-22 ⑬）；
 * - verdict 由代码按硬伤推出：有一项 failed 即不通过。
 */

/** 规则项要的、取数一步备好的输入 */
export interface DraftRuleContext {
  readonly channel: TicketChannel;
  readonly site: Site;
  readonly storeId: string;
  /** 本封来信的语言（③b 判定的） */
  readonly language: string;
  readonly letterText: string;
  readonly producers: readonly ProducerPattern[];
  /** 来信与往来里出现的订单号 → 所在的店铺（镜像里没有的不在里面） */
  readonly orderStores: ReadonlyMap<string, readonly string[]>;
  /** 对工单店铺生效的链接白名单（亚马逊为空） */
  readonly whitelist: readonly string[];
  /** 工单的内部备注（第 55 张建表前为空） */
  readonly internalNotes: readonly string[];
}

/** 西班牙语的 tú 说法（用 usted 的回复里不该出现）：前后不是字母，免得把 «tuvo»「estudio」算进去 */
const TU_FORMS = /(?<!\p{L})(tú|tu|tus|te|ti|contigo)(?!\p{L})/giu;

/** 西班牙语回复一律用 usted 敬语（PRD R-LG，起草规则第 2 条）：其余语言不判 */
export function checkUsted(body: string, language: string): ReplyCheckFinding[] {
  if (!language.toLowerCase().startsWith('es')) return [];
  const found = [...body.matchAll(TU_FORMS)].map((m) => m[0]);
  if (found.length === 0) return [];
  return [
    {
      excerpt: [...new Set(found)].join('、'),
      reason: '西班牙语回复要用 usted 敬语，不用 tú 的说法',
    },
  ];
}

/** 正文里别的店铺的订单号（本店铺镜像里也有的不算：Shopify 订单名各店铺会重号） */
function otherStoreOrders(body: string, context: DraftRuleContext): Set<string> {
  return new Set(
    orderNumbersIn(body).filter((n) => {
      const stores = context.orderStores.get(n);
      return stores !== undefined && !stores.includes(context.storeId);
    }),
  );
}

/** 规则项三项（渠道内容能力、语言一致、不泄露内部信息）各自标出的句子 */
export function draftRuleFindings(
  body: string,
  context: DraftRuleContext,
): ReadonlyMap<Extract<ReplyCheckItem, 'channel' | 'language' | 'internal'>, ReplyCheckFinding[]> {
  return new Map([
    [
      'channel',
      checkChannelContent(body, context, {
        images: [],
        unknownImages: 0,
        imageBytes: 0,
        links: [],
        whitelist: context.whitelist,
      }),
    ],
    [
      'language',
      [
        ...checkLanguage(body, { language: context.language, letterText: context.letterText }),
        ...checkUsted(body, context.language),
      ],
    ],
    [
      'internal',
      checkInternal(body, {
        producers: context.producers,
        otherStoreOrders: otherStoreOrders(body, context),
        internalNotes: context.internalNotes,
      }),
    ],
  ] as const);
}

/** check 模型给这一版的结果（已对到版本上）；不可用为 null */
export interface DraftModelFindings {
  readonly policy: readonly ReplyCheckFinding[];
  /** 未标注的事实或动作声明、时态与执行状态（都归「事实有来源」） */
  readonly facts: readonly ReplyCheckFinding[];
}

/** 合成一版的 5 项（按 R-CK 的行序）与 verdict（见文件头） */
export function draftCheckOf(input: {
  readonly rules: ReturnType<typeof draftRuleFindings>;
  /** 代码核对出的「事实有来源」硬伤（依据、前置条件、意图允许的动作） */
  readonly facts: readonly ReplyCheckFinding[];
  readonly model: DraftModelFindings | null;
  readonly rewrite: DraftRewrite | null;
}): DraftCheck {
  const { model } = input;
  const result = (
    item: ReplyCheckItem,
    findings: readonly ReplyCheckFinding[],
    unavailable = false,
  ): ReplyCheckItemResult => ({
    item,
    status: findings.length > 0 ? 'failed' : unavailable ? 'unavailable' : 'passed',
    findings: [...findings],
  });
  const byItem: Record<ReplyCheckItem, ReplyCheckItemResult> = {
    facts: result('facts', [...input.facts, ...(model?.facts ?? [])], model === null),
    policy: result('policy', model?.policy ?? [], model === null),
    channel: result('channel', input.rules.get('channel') ?? []),
    language: result('language', input.rules.get('language') ?? []),
    internal: result('internal', input.rules.get('internal') ?? []),
  };
  const items = replyCheckItems.map((item) => byItem[item]);
  return {
    items,
    modelAvailable: model !== null,
    verdict: items.some((item) => item.status === 'failed') ? 'failed' : 'passed',
    rewrite: input.rewrite,
    ruleVersion: REPLY_RULES_VERSION,
  };
}

/** 5 项都通过（check 不可用记 unavailable 的不算，5.2 第 4 条「检查全部通过」） */
export function checksAllPassed(check: Pick<DraftCheck, 'items'>): boolean {
  return check.items.every((item) => item.status === 'passed');
}
