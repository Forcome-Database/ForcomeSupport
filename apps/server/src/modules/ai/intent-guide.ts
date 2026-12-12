import { intentLabels, intents, type Intent } from '@forcome/contracts';
import { delimitInstructions, type IntentInstructions } from './instructions';

/*
 * 意图层（7 段上下文的第 ③ 段，规格 4.1 ③a；合并期待办 18）：12 个意图的定义、适用与不适用条件、正反例，以及意图之间怎么取舍，
 * 由 triage 的提示词引用。正文取自口径建议 18 的附件初稿（.scratch/phase2-wayfinding/assets/口径建议-18-附-…md）。
 * P19「处理说明」（K21，第 43 张）接上后：「适用与不适用」与正反例取这次计算开始时生效的全局发布版本（ai.intent_flow_version），
 * INTENT_GUIDES 只作还没发布过的意图的初稿（instructions.ts 的 initialInstructions）；定义与意图之间的先后仍在代码里，随发版。
 * 分诊的意图层各店铺一样（这两项只能全局，R-ST-04「意图只能全局配置」）。
 * 这一段逐字稳定（前缀缓存）：不放日期、次数等会变的内容；处理说明是客服主管写的受信内容，仍按段定界（instructions.ts 的 delimitInstructions）。
 */

export interface IntentGuide {
  /** 定义：一句 */
  readonly definition: string;
  /** 适用条件（初稿） */
  readonly applies: string;
  /** 不适用条件（写明该归哪个；初稿） */
  readonly excludes: string;
  /** 正例：客户原文（初稿） */
  readonly examples: readonly string[];
  /** 反例：客户原文、该归哪个意图与补充说明（初稿） */
  readonly counterExample: {
    readonly text: string;
    readonly intent: Intent;
    readonly note?: string;
  };
}

export const INTENT_GUIDES: Readonly<Record<Intent, IntentGuide>> = {
  product_inquiry: {
    definition: '与具体订单无关，询问产品本身：规格、兼容、用法、材质、包装内含什么。',
    applies:
      '问参数、适配车型或接口、能否用于某种场景、两款型号的区别；已买过的客户问另一款的参数也算。',
    excludes:
      '已买的产品出了问题归 product_issue；问价格、库存、运费、能否寄到归 purchase_inquiry；问配件归 warranty_parts；批量采购归 wholesale_partnership。',
    examples: [
      'Does the V2 fit a Tesla Model Y 12V socket?',
      '¿La aspiradora funciona con el enchufe de 24 V de un camión?',
    ],
    counterExample: { text: "My V2 won't turn on in my Model Y.", intent: 'product_issue' },
  },
  purchase_inquiry: {
    definition: '下单前问购买条件：价格、促销、库存、运费、配送时效、能否寄到、付款方式。',
    applies: '还没下单，问有没有货、有没有折扣、寄到某地要多久。',
    excludes:
      '已下单问物流归 order_status；问参数归 product_inquiry；达到批量或问经销归 wholesale_partnership。',
    examples: [
      'Do you ship to Puerto Rico? How long would it take?',
      '¿Tienen el modelo blanco disponible? ¿Cuánto tarda el envío a Monterrey?',
    ],
    counterExample: { text: 'I ordered last week, when will it arrive?', intent: 'order_status' },
  },
  wholesale_partnership: {
    definition: '批量采购、经销或代理、渠道合作、样品、网红或媒体合作。',
    applies:
      '写明批量（单次 10 台及以上），或提到 wholesale、bulk、distributor、reseller、mayoreo、distribuidor、partnership。',
    excludes: '买两三件问优惠归 purchase_inquiry。',
    examples: [
      'Wholesale pricing for 200 units?',
      'Somos distribuidores en Guadalajara, ¿manejan precio de mayoreo?',
    ],
    counterExample: { text: 'Can I get a discount if I buy 2?', intent: 'purchase_inquiry' },
  },
  order_status: {
    definition: '已下单，问订单状态、发货与物流进度、预计送达、运单号，且物流没有异常。',
    applies: '问发货了吗、到哪了、什么时候到、要运单号。',
    excludes:
      '客户说物流停住不动、超过预计送达、显示签收但没收到的归 not_received；改地址或取消归 order_change；要发票归 invoice_receipt。',
    examples: ['Has my order shipped yet?', '¿Me pueden dar el número de rastreo de mi pedido?'],
    counterExample: {
      text: "Tracking hasn't updated since Sep 5. It was due yesterday.",
      intent: 'not_received',
    },
  },
  not_received: {
    definition: '订单在途或显示已送达，但物流出了异常。',
    applies: '轨迹停滞；超过预计送达；显示签收但没收到；退回发件人；地址问题无法投递；担心丢件。',
    excludes: '收到了但东西不对、坏了、少了归 arrival_issue；轨迹正常只问进度归 order_status。',
    examples: [
      'Is the package lost? I need it before my road trip next Tuesday.',
      'Dice entregado pero no recibí nada.',
    ],
    counterExample: {
      text: 'The box arrived crushed and the hose is cracked.',
      intent: 'arrival_issue',
    },
  },
  order_change: {
    definition: '签收前要求改订单：改收货地址、取消、改颜色型号或数量、合并订单。',
    applies: '签收前提出的上述要求；已发货的也归这里。',
    excludes: '签收后要取消或退钱归 return_refund；只问物流归 order_status。',
    examples: [
      'Can I change my shipping address?',
      'Quiero cancelar mi pedido, me equivoqué de modelo.',
    ],
    counterExample: {
      text: 'I received it but want to cancel and get my money back.',
      intent: 'return_refund',
    },
  },
  arrival_issue: {
    definition: '收到了，但与订单不符，或到货时外观、件数就有问题。',
    applies: '错发（颜色、型号）、漏发或少件、外观或包装破损、配件缺失；客户同时要退款的也归这里。',
    excludes: '外观完好、用了一段时间才出问题归 product_issue；没收到归 not_received。',
    examples: [
      'Received the wrong color, ordered black.',
      'Me llegó sin el cargador, faltan piezas.',
    ],
    counterExample: {
      text: 'It arrived fine but stopped working after 3 days.',
      intent: 'product_issue',
    },
  },
  product_issue: {
    definition: '使用中功能出问题，或客户不会用。',
    applies: '吸力变弱、不充电、异响、开不了机、怎么清洁、怎么安装；没提出退款或退货。',
    excludes: '明确要退款或退货归 return_refund；要买配件归 warranty_parts。',
    examples: [
      'After a few weeks the suction got really weak. Is something broken?',
      'La manguera está rota.',
    ],
    counterExample: {
      text: 'El aspirador dejó de funcionar en menos de una semana, quiero mi reembolso.',
      intent: 'return_refund',
    },
  },
  return_refund: {
    definition: '签收后要求退货、退款或换货，或问退货流程、退货地址、退款进度。',
    applies: '要退货、怎么退、退款到账了吗；用过不满意要退；故障后明确要退款；重复扣款。',
    excludes: '签收前要取消归 order_change；错发、少件、到货破损（即使要退款）归 arrival_issue。',
    examples: [
      "I'd like to return the vacuum, it's too loud for me.",
      'Ya devolví el producto hace dos semanas, ¿cuándo me llega el reembolso?',
    ],
    counterExample: { text: 'I got the wrong color, please refund me.', intent: 'arrival_issue' },
  },
  warranty_parts: {
    definition: '问保修政策与保修期，或要买、换配件与耗材，或保修期外的维修与换件报价。',
    applies: '保修多久、哪里买滤芯、配件多少钱、过保了能修吗；围绕配件的问题（含兼容）都归这里。',
    excludes: '保修期内坏了要处理归 product_issue；问整机参数归 product_inquiry。',
    examples: [
      'Where can I buy a replacement filter for the V2?',
      '¿Cuánto cuesta una manguera de repuesto? Mi garantía ya venció.',
    ],
    counterExample: {
      text: 'My vacuum stopped charging, is it covered by warranty?',
      intent: 'product_issue',
    },
  },
  invoice_receipt: {
    definition: '要发票、收据、付款凭证，或改发票抬头。',
    applies: '要订单的发票、要收据报销、发票抬头写错了、要 CFDI。',
    excludes: '重复扣款、金额不对归 return_refund。',
    examples: [
      'Can I get an invoice for order #1057?',
      'Necesito un comprobante de compra para mi empresa.',
    ],
    counterExample: { text: 'I was charged twice for the same order.', intent: 'return_refund' },
  },
  review_feedback: {
    definition: '客户主动谈评价，或反馈使用感受与建议，没有要处理的问题。',
    applies: '说已经或打算写评价、问能否修改评价、提产品改进建议。',
    excludes:
      '借评价投诉具体问题的归该问题对应的意图，评价记为次意图；以差评相威胁的另报风险信号 platform_risk。',
    examples: [
      'Now that the issue is solved, should I update my review?',
      'Me gustaría sugerir que incluyan una bolsa para guardarla.',
    ],
    counterExample: {
      text: 'The vacuum broke and I will say so in my review.',
      intent: 'product_issue',
      note: '次意图评价与反馈',
    },
  },
};

/** 有几个诉求时主意图的取舍（允许动作风险高的在前）：其余的记次意图，最多一个 */
export const INTENT_PRECEDENCE: readonly Intent[] = [
  'return_refund',
  'arrival_issue',
  'not_received',
  'order_change',
  'warranty_parts',
  'product_issue',
  'invoice_receipt',
  'order_status',
  'product_inquiry',
  'purchase_inquiry',
  'wholesale_partnership',
  'review_feedback',
];

/**
 * 分诊的意图层（triage 的 system 里）：每个意图「[键] 中文名」、定义，再接定界的「适用与不适用」与正反例（全局在用的版本），
 * 末尾是意图之间的取舍
 */
export function intentLayer(content: Readonly<Record<Intent, IntentInstructions>>): string {
  const blocks = intents.map((intent) => {
    const { sections, examples } = content[intent];
    const positives = examples.filter((e) => e.kind === 'positive');
    const negatives = examples.filter((e) => e.kind === 'negative');
    return [
      `[${intent}] ${intentLabels[intent]}`,
      `定义：${INTENT_GUIDES[intent].definition}`,
      delimitInstructions(
        [
          sections.applicability,
          `正例：${positives.map((e) => `「${e.text}」${e.note ? `（${e.note}）` : ''}`).join('；') || '无'}`,
          `反例：${negatives.map((e) => `「${e.text}」归 ${e.intent}${e.note ? `，${e.note}` : ''}`).join('；') || '无'}`,
        ].join('\n'),
      ),
    ].join('\n');
  });
  return `${blocks.join('\n\n')}

有几个诉求时，主意图取客户要我方做的事，不取他描述的经过；并列时按这个先后取排在前面的作主意图，另一个作次意图：${INTENT_PRECEDENCE.join(' > ')}。`;
}
