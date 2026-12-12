import {
  draftActionLabels,
  intentLabels,
  intents,
  type ActionLineGroup,
  type AfterSendExecutor,
  type DraftAction,
  type DraftNeed,
  type Intent,
  type Platform,
} from '@forcome/contracts';
import { INTENT_GUIDES } from './intent-guide';

/*
 * 意图流程的结构化部分（PRD 7.3 R-IN 表；规格 3.8「结构化部分在代码里，随发版」、4.1 ③c ③e、4.2；合并期待办 21）：
 * 各意图需要的信息（依据齐全度的分母，R-SD-05）、预取什么、允许的动作（含前置条件）与能不能放开自动发送。处理说明五段与正反例
 * （ai.intent_flow_version，P19 K21）在第 47 张，没有接上之前起草只用这里与知识库。
 * - 需要的信息只收代码判得了「取没取到」的三项：订单（关联订单的订单事实）、物流（订单上的运单轨迹）、知识（检索到适用的条目）。
 *   型号、症状、照片这类要客户给的，由草稿去索要（customerMaterials、R-DF-01 的「索要信息」版），不进齐全度。
 * - 多诉求时预取取主、次意图的并集，允许的动作只取主意图的（规格 4.1 ③c、D-41 ⑭）。
 * - 动作的组与谁做（R-IN「发出后 · 不需审批」组）：查件是要人去做的（发出时生成人工操作清单，指派给发送人），转售后确认、转销售
 *   是系统在发出时执行的，其余都是审批项。是否会产生 FSH 现金支出（5.2 第 3 条）按动作定：补发（快递费用报备）、部分补偿、
 *   免退货退款（额外赔偿报备）。
 */

export interface IntentFlow {
  /** 给哪几种方案（R-DF-01、R-IN；起草提示词的意图层逐字引用，处理说明 K21 接上前的初稿） */
  readonly schemes: string;
  /** 需要的信息（R-SD-05 依据齐全度的应取项）；空为不需要查什么，齐全度按 1 算 */
  readonly needs: readonly DraftNeed[];
  /** 允许的动作（R-IN「允许的动作」；zod 枚举在 contracts draftActions，哪个意图允许哪几个由这里判） */
  readonly actions: readonly DraftAction[];
  /** 锁定、不能放开自动发送（评价与反馈，R-IN 与 AC-AI-30 的 P19 锁定） */
  readonly autoSendLocked: boolean;
}

export const INTENT_FLOWS: Readonly<Record<Intent, IntentFlow>> = {
  product_inquiry: {
    schemes: '按知识段的产品事实直接回答；一般只有一种答法，出 1 版',
    needs: ['knowledge'],
    actions: [],
    autoSendLocked: false,
  },
  purchase_inquiry: {
    schemes: '按知识段的促销、物流与库存如实回答；亚马逊只陈述事实；一般出 1 版',
    needs: ['knowledge'],
    actions: [],
    autoSendLocked: false,
  },
  wholesale_partnership: {
    schemes: '告知会转交销售同事、2 个工作日内联系（动作：转销售）；出 1 版',
    needs: [],
    actions: ['transfer_sales'],
    autoSendLocked: false,
  },
  order_status: {
    schemes: '按订单与物流事实如实告知进度；只问状态时只有一种答法，出 1 版',
    needs: ['order', 'tracking'],
    actions: [],
    autoSendLocked: false,
  },
  not_received: {
    schemes:
      'A 先查件再定（查件）· B 先补发（补发，前置：停滞满 5 天或超过预计送达）· C 部分补偿或部分退款；轨迹取不到时不承诺补发',

    needs: ['order', 'tracking'],
    actions: ['trace_request', 'reship', 'compensation', 'partial_refund'],
    autoSendLocked: false,
  },
  order_change: {
    schemes:
      'Shopify 未发货：改地址或取消；亚马逊订单平台不许改地址，未发货时提议取消后重新下单；已发货的说明不能改',
    needs: ['order'],
    actions: ['change_address', 'cancel'],
    autoSendLocked: false,
  },
  arrival_issue: {
    schemes: 'A 补发 · B 免退货退款 · C 客户退回后退款；先索要照片的另写一句',

    needs: ['order'],
    actions: ['reship', 'refund_no_return', 'refund'],
    autoSendLocked: false,
  },
  product_issue: {
    schemes: 'A 先排查（按知识段的排查树）· B 索要照片或视频 · C 直接转售后确认；不直接寄配件',

    needs: ['order', 'knowledge'],
    actions: ['aftersales_confirm'],
    autoSendLocked: false,
  },
  return_refund: {
    schemes:
      '亚马逊配送（FBA）只指平台退货入口；自发货与 Shopify 第一封只给退货指引、不带退款动作，可写「收到退货后退款」；客户说已退回的可带退款',

    needs: ['order', 'knowledge'],
    actions: ['refund', 'refund_no_return'],
    autoSendLocked: false,
  },
  warranty_parts: {
    schemes: '判断在保或过保，过保按配件表报价；要寄配件的转售后确认；亚马逊不写站外付款方式',
    needs: ['knowledge'],
    actions: ['aftersales_confirm'],
    autoSendLocked: false,
  },
  invoice_receipt: {
    schemes: '指引客户自己取订单收据（订单确认邮件、订单状态页）；不生成、不附发票；出 1 版',
    needs: ['order', 'knowledge'],
    actions: [],
    autoSendLocked: false,
  },
  review_feedback: {
    schemes: '感谢反馈、回应建议；不引导、不交换好评；出 1 版',
    needs: [],
    actions: [],
    autoSendLocked: true,
  },
};

/** 动作的组、谁做、会不会产生 FSH 现金支出（见文件头） */
export const ACTION_META: Readonly<
  Record<
    DraftAction,
    {
      readonly group: ActionLineGroup;
      readonly executor: AfterSendExecutor | null;
      readonly cashOut: boolean;
    }
  >
> = {
  trace_request: { group: 'after_send', executor: 'agent', cashOut: false },
  reship: { group: 'approval', executor: null, cashOut: true },
  compensation: { group: 'approval', executor: null, cashOut: true },
  partial_refund: { group: 'approval', executor: null, cashOut: false },
  refund: { group: 'approval', executor: null, cashOut: false },
  refund_no_return: { group: 'approval', executor: null, cashOut: true },
  change_address: { group: 'approval', executor: null, cashOut: false },
  cancel: { group: 'approval', executor: null, cashOut: false },
  aftersales_confirm: { group: 'after_send', executor: 'system', cashOut: false },
  transfer_sales: { group: 'after_send', executor: 'system', cashOut: false },
};

/** 主、次意图要预取与需要的信息（并集，按 draftNeeds 的先后）；意图不明为空 */
export function needsOf(intent: Intent | null, secondary: Intent | null): DraftNeed[] {
  const wanted = new Set([
    ...(intent ? INTENT_FLOWS[intent].needs : []),
    ...(secondary ? INTENT_FLOWS[secondary].needs : []),
  ]);
  return (['order', 'tracking', 'knowledge'] as const).filter((need) => wanted.has(need));
}

/** 允许的动作：只取主意图的（D-41 ⑭） */
export function allowedActionsOf(intent: Intent | null): readonly DraftAction[] {
  return intent ? INTENT_FLOWS[intent].actions : [];
}

/** 前置条件判断要的事实（代码从订单事实算好，ai/draft-facts.ts） */
export interface ActionPreconditionFacts {
  readonly platform: Platform;
  /** 取到订单事实了没有 */
  readonly orderKnown: boolean;
  /** 订单金额（取不到为 null） */
  readonly orderTotal: number | null;
  /** 订单上的运单号 */
  readonly trackingNumbers: readonly string[];
  /** 已有发货（有履约或运单号） */
  readonly shipped: boolean;
  /** 已签收 */
  readonly delivered: boolean;
  /** 轨迹停滞满 5 天或超过预计送达（R-IN「未收到与异常」的补发前置条件）；轨迹不可用、查询中为 null（判不了，E-33） */
  readonly stalledOrLate: boolean | null;
}

/**
 * 动作的前置条件（规格 4.2 左列「前置条件（订单状态、金额上限、是否已有同类审批单）」；R-IN 各意图「允许的动作」的括注）：
 * 返回不成立的原因（中文，写进「事实有来源」的硬伤），成立为 null。是否已有同类审批单随审批单（第 18、19 片）接上。
 */
export function preconditionFailure(
  action: DraftAction,
  intent: Intent,
  facts: ActionPreconditionFacts,
  amount: number | null,
): string | null {
  const needsOrder: readonly DraftAction[] = [
    'trace_request',
    'reship',
    'compensation',
    'partial_refund',
    'refund',
    'refund_no_return',
    'change_address',
    'cancel',
  ];
  if (needsOrder.includes(action) && !facts.orderKnown) return '未关联订单，不能承诺依赖订单的事';
  switch (action) {
    case 'trace_request':
      return facts.trackingNumbers.length > 0 ? null : '订单上没有承运商单号，不能查件';
    case 'reship':
      if (intent !== 'not_received') return null;
      if (facts.stalledOrLate === null) return '物流轨迹暂不可用，判不了停滞，不能承诺补发';
      return facts.stalledOrLate ? null : '轨迹没有停滞满 5 天、也没超过预计送达，不能补发';
    case 'change_address':
      if (facts.platform !== 'shopify') return '亚马逊订单平台不允许改地址';
      return facts.shipped ? '订单已发货，不能改地址' : null;
    case 'cancel':
      return facts.shipped ? '订单已发货，不能取消' : null;
    case 'partial_refund':
    case 'refund':
    case 'refund_no_return':
    case 'compensation':
      if (amount !== null && facts.orderTotal !== null && amount > facts.orderTotal) {
        return '金额超过订单金额';
      }
      return null;
    default:
      return null;
  }
}

const NEED_WORDS: Readonly<Record<DraftNeed, string>> = {
  order: '订单（订单号或下单邮箱）',
  tracking: '物流轨迹',
  knowledge: '知识条目',
};

/**
 * 起草与检查的意图层（7 段上下文的第 ③ 段）：12 个意图的定义（与分诊同一份 INTENT_GUIDES）、需要的信息、允许的动作与给哪几种方案。
 * 只由代码与配置给，逐字稳定（前缀缓存）；处理说明五段（K21，第 47 张）接上后在这里换成库里的当前版本
 */
export function draftIntentLayer(): string {
  return intents
    .map((intent) => {
      const flow = INTENT_FLOWS[intent];
      const guide = INTENT_GUIDES[intent];
      return [
        `[${intent}] ${intentLabels[intent]}`,
        `定义：${guide.definition}`,
        `需要的信息：${flow.needs.map((need) => NEED_WORDS[need]).join('、') || '无'}`,
        `允许的动作：${flow.actions.map((action) => `${action}（${draftActionLabels[action]}）`).join('、') || '无'}`,
        `方案：${flow.schemes}`,
      ].join('\n');
    })
    .join('\n\n');
}
