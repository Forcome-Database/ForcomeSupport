import type { DraftAction, Intent, MissingFactType, ReplyType } from '@forcome/contracts';
import type { CheckDraftOutput } from './prompts/check-draft';
import type { DraftOutput, DraftVersionOutput } from './prompts/draft';

/*
 * 开发、e2e 与截图里 Fake 模型的起草、检查、改写与回译应答（合并期待办 21）：照提示词里的内容写——来信的语言（英语或西班牙语，
 * 西班牙语用 usted）、客户的名字、主意图与允许的动作、⑤ 事实段里的订单号、发货与轨迹日期、⑤ 知识段的条目 key；依据标注指向真实的
 * 事实编号与知识条目，正文里的值逐字取自依据，代码核对过得去。只管 Fake，真实网关由模型写；测试要别的应答用 FakeModels.script。
 * - 起草：按意图给 3 版或 1 版加原因；未关联订单时一版问全订单号与下单邮箱（E-14），来信里有订单号或邮箱的列进缺少的事实（③f 补查）；
 *   物流轨迹取不到时只给一版「先查件再定」、不承诺补发（E-33）；风险工单的参考草稿只致歉与安抚（I29 ②）。
 * - 检查：三项都不标；改写：去掉检查标出的那几句（动作行随句子去掉）。
 * - 回译：句子都出自这里的句式，按句式逐句对回中文；认不出的句子写「（模拟）」，一句也认不出时交回 Fake 的默认值。
 * 不会抛错：认不出的意图按「已收到、会尽快回复」写一版。
 */

type Lang = 'en' | 'es';

interface Ymd {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

interface Vars {
  readonly first?: string;
  readonly order?: string;
  readonly carrier?: string;
  readonly tracking?: string;
  readonly amount?: string;
  readonly date?: Ymd;
}

interface Phrase {
  readonly en: string;
  readonly es: string;
  readonly zh: string;
}

/** 每条一句（回译按句对回）；占位 {first} {order} {carrier} {tracking} {amount} {date}，同一句里各出现一次 */
const PHRASES = {
  greet: { en: 'Hi {first},', es: 'Hola {first}:', zh: '{first} 您好，' },
  thanks: {
    en: 'Thank you for reaching out.',
    es: 'Gracias por escribirnos.',
    zh: '感谢您的来信。',
  },
  sorry: {
    en: "I'm sorry for the trouble with your order.",
    es: 'Lamentamos mucho las molestias con su pedido.',
    zh: '您的订单给您带来了麻烦，非常抱歉。',
  },
  shipped: {
    en: 'Your order {order} shipped on {date}.',
    es: 'Su pedido {order} se envió el {date}.',
    zh: '您的订单 {order} 已于 {date} 发出。',
  },
  placed: {
    en: 'We can see your order {order}, placed on {date}.',
    es: 'Vemos su pedido {order}, realizado el {date}.',
    zh: '我们查到了您 {date} 下的订单 {order}。',
  },
  lastScan: {
    en: 'The last tracking update from {carrier} was on {date}.',
    es: 'La última actualización de {carrier} fue el {date}.',
    zh: '{carrier} 最后一次更新物流是在 {date}。',
  },
  delivered: {
    en: '{carrier} shows it as delivered on {date}.',
    es: '{carrier} indica que se entregó el {date}.',
    zh: '{carrier} 显示已于 {date} 签收。',
  },
  trace: {
    en: 'We will ask {carrier} to open a trace on {tracking} today and will update you as soon as we hear back.',
    es: 'Hoy mismo pediremos a {carrier} que investigue el envío {tracking} y le avisaremos en cuanto tengamos noticias.',
    zh: '我们今天会请 {carrier} 对运单 {tracking} 发起查件，一有消息就告诉您。',
  },
  reship: {
    en: 'We will send you a replacement for order {order} at no cost.',
    es: 'Le enviaremos un reemplazo del pedido {order} sin costo.',
    zh: '我们会免费为订单 {order} 给您补发一件。',
  },
  partialRefund: {
    en: 'If you would rather keep waiting, we can also issue a partial refund for the delay.',
    es: 'Si prefiere seguir esperando, también podemos hacerle un reembolso parcial por el retraso.',
    zh: '如果您愿意再等等，我们也可以就延误给您部分退款。',
  },
  waitMore: {
    en: 'Carriers sometimes pause scans for a few days; if there is still no update in 3 business days, please reply and we will arrange the next step.',
    es: 'A veces la paquetería tarda unos días en registrar movimientos; si en 3 días hábiles no hay novedades, respóndanos y organizaremos el siguiente paso.',
    zh: '承运商有时几天不更新扫描；如果 3 个工作日后仍没有更新，请回复我们，我们会安排下一步。',
  },
  checking: {
    en: 'We are checking this with our warehouse and will get back to you within 1 business day.',
    es: 'Lo estamos revisando con nuestro almacén y le responderemos en 1 día hábil.',
    zh: '我们正在和仓库核实，1 个工作日内回复您。',
  },
  askOrder: {
    en: 'To look into this, could you please reply with your order number and the email address you used to place the order?',
    es: 'Para revisarlo, ¿podría indicarnos su número de pedido y el correo electrónico con el que hizo la compra?',
    zh: '为了帮您查询，麻烦回复您的订单号和下单时用的邮箱。',
  },
  photo: {
    en: 'Could you send us a photo of the item and the packaging?',
    es: '¿Podría enviarnos una foto del producto y del empaque?',
    zh: '麻烦发一张商品和包装的照片给我们。',
  },
  photoWhy: {
    en: 'It will help us sort this out quickly.',
    es: 'Así podremos resolverlo más rápido.',
    zh: '这样能更快帮您处理。',
  },
  refundNoReturn: {
    en: 'We will refund {amount} for order {order}, and there is no need to return the item.',
    es: 'Le reembolsaremos {amount} del pedido {order} y no es necesario devolver el producto.',
    zh: '我们会退还订单 {order} 的 {amount}，商品不用退回。',
  },
  refundAfterReturn: {
    en: 'Once the item is back with us, we will refund {amount} for order {order}.',
    es: 'En cuanto recibamos el producto de vuelta, le reembolsaremos {amount} del pedido {order}.',
    zh: '收到退回的商品后，我们会退还订单 {order} 的 {amount}。',
  },
  troubleshoot: {
    en: 'Please clean the filter, check the brush roll and hose for blockages, and fully charge the unit before trying again.',
    es: 'Le pedimos limpiar el filtro, revisar que el cepillo y la manguera no estén obstruidos y cargar el equipo por completo antes de volver a probar.',
    zh: '请清洗滤网，检查滚刷和软管有没有堵塞，充满电后再试。',
  },
  video: {
    en: 'Could you send us a short video showing the problem?',
    es: '¿Podría enviarnos un video corto donde se vea el problema?',
    zh: '麻烦发一段能看出问题的短视频给我们。',
  },
  videoWhy: {
    en: 'It will help our team find the cause quickly.',
    es: 'Así nuestro equipo podrá encontrar la causa más rápido.',
    zh: '这样我们的同事能更快找到原因。',
  },
  aftersales: {
    en: "We'll ask our after-sales team to check it and get back to you.",
    es: 'Pediremos a nuestro equipo de posventa que lo revise y le responderemos.',
    zh: '我们会请售后同事确认，再回复您。',
  },
  warranty: {
    en: "We'll ask our after-sales team to confirm the warranty and the right part for your model.",
    es: 'Pediremos a nuestro equipo de posventa que confirme la garantía y la pieza adecuada para su modelo.',
    zh: '我们会请售后同事确认保修情况和适合您型号的配件。',
  },
  returnAmazon: {
    en: 'You can request a return for order {order} from Your Orders on Amazon, and the refund is issued once the return is received.',
    es: 'Puede solicitar la devolución del pedido {order} desde Mis pedidos en Amazon; el reembolso se emite cuando se recibe la devolución.',
    zh: '您可以在亚马逊「我的订单」里为订单 {order} 申请退货，退货签收后会退款。',
  },
  returnShop: {
    en: 'Please reply to this email and we will send you the return instructions for order {order}.',
    es: 'Responda a este correo y le enviaremos las instrucciones de devolución del pedido {order}.',
    zh: '请回复这封邮件，我们会把订单 {order} 的退货说明发给您。',
  },
  returnShopRefund: {
    en: 'Once the return arrives, your refund will be processed.',
    es: 'En cuanto llegue la devolución, se procesará su reembolso.',
    zh: '退货到了之后会给您办理退款。',
  },
  changeAddress: {
    en: 'We will update the shipping address on order {order} before it ships.',
    es: 'Actualizaremos la dirección de envío del pedido {order} antes de que salga.',
    zh: '我们会在订单 {order} 发货前改好收货地址。',
  },
  cancel: {
    en: 'We will cancel order {order} before it ships.',
    es: 'Cancelaremos el pedido {order} antes de que se envíe.',
    zh: '我们会在订单 {order} 发货前取消它。',
  },
  alreadyShipped: {
    en: 'Your order {order} already shipped on {date}, so it can no longer be changed.',
    es: 'Su pedido {order} ya se envió el {date}, por lo que ya no es posible modificarlo.',
    zh: '您的订单 {order} 已于 {date} 发出，已经改不了了。',
  },
  amazonNoChange: {
    en: 'Amazon does not allow us to change the address on an order.',
    es: 'Amazon no nos permite cambiar la dirección de un pedido.',
    zh: '亚马逊不允许我们修改订单地址。',
  },
  cancelToReorder: {
    en: 'We will cancel order {order} so you can place a new one with the correct address.',
    es: 'Cancelaremos el pedido {order} para que pueda hacer uno nuevo con la dirección correcta.',
    zh: '我们会取消订单 {order}，方便您用正确的地址重新下单。',
  },
  invoiceAmazon: {
    en: 'You can download the invoice for order {order} from Your Orders on Amazon.',
    es: 'Puede descargar la factura del pedido {order} desde Mis pedidos en Amazon.',
    zh: '您可以在亚马逊「我的订单」里下载订单 {order} 的发票。',
  },
  invoiceShop: {
    en: 'You can find the receipt for order {order} in your order confirmation email or on your order status page.',
    es: 'Encontrará el recibo del pedido {order} en el correo de confirmación o en la página de estado del pedido.',
    zh: '订单 {order} 的收据在下单确认邮件或订单状态页里可以找到。',
  },
  inquiry: {
    en: 'We have checked our product information, and our team will follow up with the details for your model shortly.',
    es: 'Revisamos la información de nuestros productos y nuestro equipo le enviará los detalles para su modelo en breve.',
    zh: '我们已核对产品资料，同事会尽快把适合您型号的详细说明发给您。',
  },
  sales: {
    en: "We're passing your request to our sales team, who will contact you within 2 business days.",
    es: 'Pasaremos su solicitud a nuestro equipo de ventas, que se pondrá en contacto con usted en un plazo de 2 días hábiles.',
    zh: '我们会把您的需求转给销售同事，2 个工作日内与您联系。',
  },
  review: {
    en: 'Thank you for taking the time to share your feedback.',
    es: 'Gracias por tomarse el tiempo de compartir su opinión.',
    zh: '感谢您抽空分享反馈。',
  },
  reviewPass: {
    en: 'We have passed your comments on to our product team.',
    es: 'Ya compartimos sus comentarios con nuestro equipo de producto.',
    zh: '我们已把您的意见转给产品团队。',
  },
  received: {
    en: 'We have received your message and will get back to you shortly.',
    es: 'Hemos recibido su mensaje y le responderemos en breve.',
    zh: '我们已收到您的来信，会尽快回复您。',
  },
  patience: {
    en: 'Thank you for your patience.',
    es: 'Gracias por su paciencia.',
    zh: '感谢您的耐心。',
  },
  // 风险工单的参考草稿（I29 ②，原型 MATEO_REF 的写法；不写「已在处理」）
  refSorry: {
    en: 'Hi {first}, we are very sorry for the trouble.',
    es: 'Hola {first}: lamentamos mucho las molestias.',
    zh: '{first} 您好，非常抱歉给您带来不便。',
  },
  refRefund: {
    en: 'We have received your refund request and will write to you as soon as we have an answer.',
    es: 'Hemos recibido su solicitud de reembolso y le escribiremos en cuanto tengamos una respuesta.',
    zh: '您的退款申请我们已经收到，有结果我们会第一时间告诉您。',
  },
  refMessage: {
    en: 'We have received your message and will write to you as soon as we have an answer.',
    es: 'Hemos recibido su mensaje y le escribiremos en cuanto tengamos una respuesta.',
    zh: '您的来信我们已经收到，有结果我们会第一时间告诉您。',
  },
  refUnderstand: {
    en: 'We understand your frustration and want to resolve this as quickly as possible.',
    es: 'Entendemos su frustración y queremos resolverlo cuanto antes.',
    zh: '我们理解您的不满，会尽快解决。',
  },
} as const satisfies Record<string, Phrase>;

type PhraseKey = keyof typeof PHRASES;

const EN_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;
const ES_MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
] as const;

function dateIn(lang: Lang | 'zh', d: Ymd): string {
  if (lang === 'en') return `${EN_MONTHS[d.month - 1]} ${d.day}`;
  if (lang === 'es') return `${d.day} de ${ES_MONTHS[d.month - 1]}`;
  return `${d.month} 月 ${d.day} 日`;
}

/** 回译：英语或西班牙语写的日期换成中文 */
function zhDate(text: string): string {
  const en = /^([A-Za-z]+) (\d{1,2})$/.exec(text);
  if (en) {
    const month = EN_MONTHS.findIndex((m) => m.toLowerCase() === en[1]!.toLowerCase());
    if (month >= 0) return `${month + 1} 月 ${Number(en[2])} 日`;
  }
  const es = /^(\d{1,2}) de ([a-z]+)$/i.exec(text);
  if (es) {
    const month = ES_MONTHS.indexOf(es[2]!.toLowerCase() as (typeof ES_MONTHS)[number]);
    if (month >= 0) return `${month + 1} 月 ${Number(es[1])} 日`;
  }
  return text;
}

function fill(template: string, vars: Vars, lang: Lang | 'zh'): string {
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    if (name === 'date') return vars.date ? dateIn(lang, vars.date) : '';
    return String(vars[name as Exclude<keyof Vars, 'date'>] ?? '');
  });
}

// ---------------------------------------------------------------- 读提示词

/** 不可信段的原值：同名标签定界、JSON 编码（registry.ts 的 encodeUntrusted）；值本身是 JSON 文本的再解一层 */
function untrusted(user: string, tag: string): unknown {
  const found = new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(user);
  if (!found) return null;
  try {
    const value = JSON.parse(found[1]!) as unknown;
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  } catch {
    return null;
  }
}

const textOf = (value: unknown) => (typeof value === 'string' ? value : '');

interface OrderFact {
  readonly id: string;
  readonly number: string;
  readonly placed: Ymd;
  readonly amount: string | null;
  /** 订单上的运单（亚马逊自发货没有履约记录时只有这里有单号） */
  readonly tracking: string | null;
  readonly carrier: string | null;
}

interface ShipFact {
  readonly id: string;
  readonly date: Ymd;
  readonly tracking: string | null;
  readonly carrier: string | null;
}

interface TrackFact {
  readonly id: string;
  readonly number: string;
  readonly carrier: string;
  readonly last: Ymd | null;
  readonly delivered: Ymd | null;
}

const ymd = (y: string, m: string, d: string): Ymd => ({
  year: Number(y),
  month: Number(m),
  day: Number(d),
});

const CURRENCY_PREFIX: Readonly<Record<string, string>> = { USD: '$', CAD: 'C$', MXN: 'MX$' };

/** ⑤ 事实段（draft-facts.ts 的写法）里取订单、发货与轨迹 */
function parseFacts(text: string) {
  const lines = text.split('\n');
  let order: OrderFact | null = null;
  let ship: ShipFact | null = null;
  let track: TrackFact | null = null;
  for (const line of lines) {
    const o = /^(F\d+) 订单 (.+?)：(\d{4})-(\d{2})-(\d{2}) 下单/.exec(line);
    if (o && !order) {
      const money = /金额 (\d+(?:\.\d+)?) ([A-Z]{3})/.exec(line);
      const waybill = /运单 ([^（、；\s]+)(?:（([^）]+)）)?/.exec(line);
      order = {
        id: o[1]!,
        number: o[2]!,
        placed: ymd(o[3]!, o[4]!, o[5]!),
        amount: money ? `${CURRENCY_PREFIX[money[2]!] ?? '$'}${money[1]}` : null,
        tracking: waybill?.[1] ?? null,
        carrier: waybill?.[2] ?? null,
      };
      continue;
    }
    const f =
      /^(F\d+) 履约：(\d{4})-(\d{2})-(\d{2}) 发货(?:，单号 ([^（、，\s]+)(?:（([^）]+)）)?)?/.exec(
        line,
      );
    if (f && !ship) {
      ship = {
        id: f[1]!,
        date: ymd(f[2]!, f[3]!, f[4]!),
        tracking: f[5] ?? null,
        carrier: f[6] ?? null,
      };
      continue;
    }
    const t = /^(F\d+) 物流 (\S+?)（([^）]+)）/.exec(line);
    if (t && !track) {
      const last = /最后一条轨迹 (\d{4})-(\d{2})-(\d{2})/.exec(line);
      const done = /已签收 (\d{4})-(\d{2})-(\d{2})/.exec(line);
      track = {
        id: t[1]!,
        number: t[2]!,
        carrier: t[3]!,
        last: last ? ymd(last[1]!, last[2]!, last[3]!) : null,
        delivered: done ? ymd(done[1]!, done[2]!, done[3]!) : null,
      };
    }
  }
  return { order, ship, track };
}

interface DraftRequest {
  readonly reference: boolean;
  readonly intent: Intent | null;
  readonly lang: Lang;
  readonly amazon: boolean;
  readonly allowed: readonly DraftAction[];
  readonly missing: string;
  readonly photo: boolean;
  readonly first: string;
  readonly letter: string;
  readonly receivedAt: Ymd | null;
  readonly facts: ReturnType<typeof parseFacts>;
  readonly knowledge: readonly string[];
}

function readRequest(user: string): DraftRequest {
  const ticket = textOf(untrusted(user, 'ticket'));
  const name = /客户：(.+)/.exec(ticket)?.[1]?.trim() ?? '';
  const received = /到达时刻 (\d{4})-(\d{2})-(\d{2})/.exec(user);
  return {
    reference: user.includes('参考草稿给坐席参考'),
    intent: (/主意图：([a-z_]+)（/.exec(user)?.[1] as Intent | undefined) ?? null,
    lang: /回复语言：[^\n]*（es/.test(user) ? 'es' : 'en',
    amazon: /渠道：亚马逊/.test(user),
    allowed: [
      ...(/允许的动作（只能从这里选）：(.*)/.exec(user)?.[1] ?? '').matchAll(/([a-z_]+)（/g),
    ].map((m) => m[1] as DraftAction),
    missing: /取不到的依据：(.*)/.exec(user)?.[1] ?? '无',
    photo: /要客户补充的材料：[^\n]*照片/.test(user),
    first: name.split(/\s+/)[0] || 'there',
    letter: textOf(untrusted(user, 'letter')),
    receivedAt: received ? ymd(received[1]!, received[2]!, received[3]!) : null,
    facts: parseFacts(textOf(untrusted(user, 'facts'))),
    knowledge: [...user.matchAll(/<entry key="([^"]+)" title="/g)].map((m) => m[1]!),
  };
}

// ---------------------------------------------------------------- 起草

interface Unit {
  readonly key: PhraseKey;
  readonly vars?: Vars;
  readonly basis?: readonly string[];
  readonly action?: {
    readonly action: DraftAction;
    readonly target: string | null;
    readonly amount: string | null;
  };
}

interface Plan {
  readonly scheme: string;
  readonly replyType: ReplyType;
  readonly commitment: boolean;
  readonly units: readonly Unit[];
  readonly missingFacts?: readonly { type: MissingFactType; excerpt: string }[];
}

interface Drafted {
  readonly plans: readonly Plan[];
  readonly singleReason: string | null;
  readonly uncertainty: DraftOutput['uncertainty'];
}

function renderVersion(plan: Plan, req: DraftRequest, greet: boolean): DraftVersionOutput {
  const sentences: DraftVersionOutput['sentences'] = [];
  const actions: DraftVersionOutput['actions'] = [];
  const texts = plan.units.map((unit) => {
    const text = fill(PHRASES[unit.key][req.lang], { first: req.first, ...unit.vars }, req.lang);
    const lines: string[] = [];
    if (unit.action && req.allowed.includes(unit.action.action)) {
      const id = `L${actions.length + 1}`;
      actions.push({
        id,
        ...unit.action,
        amount: unit.action.amount?.replace(/^[A-Z]*\$/, '') ?? null,
      });
      lines.push(id);
    }
    if ((unit.basis?.length ?? 0) > 0 || lines.length > 0) {
      sentences.push({ text, basis: [...(unit.basis ?? [])], actions: lines });
    }
    return text;
  });
  const head = greet ? `${fill(PHRASES.greet[req.lang], { first: req.first }, req.lang)}\n\n` : '';
  return {
    scheme: plan.scheme,
    replyType: plan.replyType,
    commitment: plan.commitment,
    body: `${head}${texts.join(' ')}`,
    sentences,
    actions,
    missingFacts: [...(plan.missingFacts ?? [])],
  };
}

const daysBetween = (a: Ymd, b: Ymd) =>
  Math.round(
    (Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86_400_000,
  );

/** 订单与物流的事实句（标依据） */
function orderUnits(req: DraftRequest, withTracking: boolean): Unit[] {
  const { order, ship, track } = req.facts;
  if (!order) return [];
  const units: Unit[] = [];
  if (ship) {
    units.push({
      key: 'shipped',
      vars: { order: order.number, date: ship.date },
      basis: [order.id, ship.id],
    });
  } else {
    units.push({
      key: 'placed',
      vars: { order: order.number, date: order.placed },
      basis: [order.id],
    });
  }
  if (withTracking && track?.delivered) {
    units.push({
      key: 'delivered',
      vars: { carrier: track.carrier, date: track.delivered },
      basis: [track.id],
    });
  } else if (withTracking && track?.last) {
    units.push({
      key: 'lastScan',
      vars: { carrier: track.carrier, date: track.last },
      basis: [track.id],
    });
  }
  return units;
}

/** 来信里客户给的订单号或下单邮箱（③e 列的缺少的事实，摘原文） */
function lettersClues(letter: string): { type: MissingFactType; excerpt: string }[] {
  const clues: { type: MissingFactType; excerpt: string }[] = [];
  const order = /\b\d{3}-\d{7}-\d{7}\b|#\d{3,}\b/.exec(letter);
  if (order) clues.push({ type: 'order_number', excerpt: order[0] });
  const email = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(letter);
  if (email) clues.push({ type: 'order_email', excerpt: email[0] });
  return clues;
}

const KNOWLEDGE_GAP = {
  missing: '知识库里没有能直接回答这封来信的条目',
  nextStep: '核对产品资料后改写，或转人工并选「AI 知识不足」',
};

function referenceDraft(req: DraftRequest): Drafted {
  const units: Unit[] = [
    { key: 'refSorry' },
    { key: req.intent === 'return_refund' ? 'refRefund' : 'refMessage' },
    { key: 'refUnderstand' },
  ];
  return {
    plans: [{ scheme: '致歉与安抚', replyType: 'progress', commitment: false, units }],
    singleReason: '风险工单只出一版参考草稿',
    uncertainty: null,
  };
}

function pipelineDraft(req: DraftRequest): Drafted {
  const { order, ship, track } = req.facts;
  const k = req.knowledge[0];
  const kb = k ? [k] : [];
  const single = (
    plan: Plan,
    reason: string,
    uncertainty: DraftOutput['uncertainty'] = null,
  ): Drafted => ({
    plans: [plan],
    singleReason: reason,
    uncertainty,
  });
  const photo: Unit[] = req.photo ? [{ key: 'photo' }, { key: 'photoWhy' }] : [];
  const needsOrder = [
    'not_received',
    'order_status',
    'arrival_issue',
    'return_refund',
    'order_change',
    'invoice_receipt',
  ];
  if (req.intent && needsOrder.includes(req.intent) && !order) {
    // E-14：一次问全订单号与下单邮箱，不透露任何订单信息；来信里有线索的列进缺少的事实（③f 补查一次）
    return single(
      {
        scheme: '先问订单号',
        replyType: 'request_info',
        commitment: false,
        units: [{ key: 'thanks' }, { key: 'askOrder' }, ...photo],
        missingFacts: lettersClues(req.letter),
      },
      '没有关联订单，先一次问全订单号与下单邮箱',
    );
  }
  const trackingNumber = track?.number ?? ship?.tracking ?? order?.tracking ?? null;
  const carrier = track?.carrier ?? ship?.carrier ?? order?.carrier ?? 'the carrier';
  switch (req.intent) {
    case 'not_received': {
      const facts = orderUnits(req, true);
      const traceUnit: Unit | null = trackingNumber
        ? {
            key: 'trace',
            vars: { carrier, tracking: trackingNumber },
            basis: [track?.id ?? ship?.id ?? order!.id, ...kb],
            action: { action: 'trace_request', target: trackingNumber, amount: null },
          }
        : null;
      if (/物流轨迹/.test(req.missing) || !traceUnit) {
        // E-33：轨迹取不到时不承诺补发，只给一版先查件再定
        return single(
          {
            scheme: '先查件再定',
            replyType: 'progress',
            commitment: false,
            units: [{ key: 'sorry' }, ...facts, traceUnit ?? { key: 'checking' }],
          },
          /物流轨迹/.test(req.missing)
            ? '物流轨迹暂不可用，查不到停滞几天，不承诺补发；轨迹恢复后可「换一版」'
            : '订单上没有承运商单号，先核实再定',
        );
      }
      const stalled =
        !track?.delivered && track?.last && req.receivedAt
          ? daysBetween(track.last, req.receivedAt) >= 5
          : false;
      const b: Plan = stalled
        ? {
            scheme: '先补发',
            replyType: 'conclusive',
            commitment: true,
            units: [
              { key: 'sorry' },
              ...facts,
              {
                key: 'reship',
                vars: { order: order!.number },
                basis: [order!.id],
                action: { action: 'reship', target: order!.number, amount: null },
              },
            ],
          }
        : {
            scheme: '再等几天',
            replyType: 'progress',
            commitment: false,
            units: [{ key: 'sorry' }, ...facts, { key: 'waitMore' }],
          };
      return {
        plans: [
          {
            scheme: '先查件再定',
            replyType: 'progress',
            commitment: false,
            units: [{ key: 'sorry' }, ...facts, traceUnit, { key: 'patience' }],
          },
          b,
          {
            scheme: '部分退款',
            replyType: 'conclusive',
            commitment: true,
            units: [
              { key: 'sorry' },
              ...facts,
              {
                key: 'partialRefund',
                action: { action: 'partial_refund', target: order!.number, amount: null },
              },
            ],
          },
        ],
        singleReason: null,
        uncertainty: null,
      };
    }
    case 'order_status':
      return single(
        {
          scheme: '告知进度',
          replyType: 'conclusive',
          commitment: false,
          units: [{ key: 'thanks' }, ...orderUnits(req, true), { key: 'patience' }],
        },
        '只问物流状态，只有一种答法',
      );
    case 'arrival_issue': {
      const amount = order!.amount;
      const money: Unit[] = amount
        ? [
            {
              key: 'refundNoReturn',
              vars: { order: order!.number, amount },
              basis: [order!.id],
              action: { action: 'refund_no_return', target: order!.number, amount },
            },
          ]
        : [];
      const back: Unit[] = amount
        ? [
            {
              key: 'refundAfterReturn',
              vars: { order: order!.number, amount },
              basis: [order!.id],
              action: { action: 'refund', target: order!.number, amount },
            },
          ]
        : [];
      const reship: Unit = {
        key: 'reship',
        vars: { order: order!.number },
        basis: [order!.id],
        action: { action: 'reship', target: order!.number, amount: null },
      };
      if (!amount) {
        return single(
          {
            scheme: '补发',
            replyType: 'conclusive',
            commitment: true,
            units: [{ key: 'sorry' }, ...photo, reship],
          },
          '订单金额取不到，只给补发一种',
        );
      }
      return {
        plans: [
          {
            scheme: '补发',
            replyType: 'conclusive',
            commitment: true,
            units: [{ key: 'sorry' }, ...photo, reship],
          },
          {
            scheme: '免退货退款',
            replyType: 'conclusive',
            commitment: true,
            units: [{ key: 'sorry' }, ...photo, ...money],
          },
          {
            scheme: '退回后退款',
            replyType: 'conclusive',
            commitment: true,
            units: [{ key: 'sorry' }, ...photo, ...back],
          },
        ],
        singleReason: null,
        uncertainty: null,
      };
    }
    case 'product_issue':
      return {
        plans: [
          {
            scheme: '先排查',
            replyType: 'troubleshooting',
            commitment: false,
            units: [{ key: 'sorry' }, { key: 'troubleshoot', basis: kb }, { key: 'patience' }],
          },
          {
            scheme: '索要视频',
            replyType: 'request_info',
            commitment: false,
            units: [{ key: 'sorry' }, { key: 'video' }, { key: 'videoWhy' }],
          },
          {
            scheme: '转售后确认',
            replyType: 'progress',
            commitment: false,
            units: [
              { key: 'sorry' },
              {
                key: 'aftersales',
                action: {
                  action: 'aftersales_confirm',
                  target: order?.number ?? null,
                  amount: null,
                },
              },
            ],
          },
        ],
        singleReason: null,
        uncertainty: k ? null : KNOWLEDGE_GAP,
      };
    case 'return_refund':
      return single(
        {
          scheme: '退货指引',
          replyType: 'conclusive',
          commitment: false,
          units: req.amazon
            ? [
                { key: 'thanks' },
                { key: 'returnAmazon', vars: { order: order!.number }, basis: [order!.id] },
              ]
            : [
                { key: 'thanks' },
                { key: 'returnShop', vars: { order: order!.number }, basis: [order!.id] },
                { key: 'returnShopRefund' },
              ],
        },
        '第一封只给退货指引，收到退货后再退款',
      );
    case 'order_change': {
      const number = order!.number;
      if (ship) {
        return single(
          {
            scheme: '说明不能改',
            replyType: 'conclusive',
            commitment: false,
            units: [
              { key: 'sorry' },
              {
                key: 'alreadyShipped',
                vars: { order: number, date: ship.date },
                basis: [order!.id, ship.id],
              },
            ],
          },
          '订单已发货，只能说明不能改',
        );
      }
      if (req.amazon) {
        return single(
          {
            scheme: '取消后重下',
            replyType: 'conclusive',
            commitment: true,
            units: [
              { key: 'amazonNoChange' },
              {
                key: 'cancelToReorder',
                vars: { order: number },
                basis: [order!.id],
                action: { action: 'cancel', target: number, amount: null },
              },
            ],
          },
          '亚马逊订单平台不许改地址，只能取消后重新下单',
        );
      }
      const cancel = /\bcancel|cancelar/i.test(req.letter);
      return single(
        {
          scheme: cancel ? '取消订单' : '改收货地址',
          replyType: 'conclusive',
          commitment: true,
          units: [
            { key: 'thanks' },
            cancel
              ? {
                  key: 'cancel',
                  vars: { order: number },
                  basis: [order!.id],
                  action: { action: 'cancel', target: number, amount: null },
                }
              : {
                  key: 'changeAddress',
                  vars: { order: number },
                  basis: [order!.id],
                  action: { action: 'change_address', target: number, amount: null },
                },
          ],
        },
        '订单还没发货，可以直接改，没有别的合理方案',
      );
    }
    case 'warranty_parts':
      return single(
        {
          scheme: '转售后确认',
          replyType: 'progress',
          commitment: false,
          units: [
            { key: 'thanks' },
            {
              key: 'warranty',
              basis: kb,
              action: { action: 'aftersales_confirm', target: order?.number ?? null, amount: null },
            },
          ],
        },
        '要寄配件的先由售后确认',
        k ? null : KNOWLEDGE_GAP,
      );
    case 'invoice_receipt':
      return single(
        {
          scheme: '指引取收据',
          replyType: 'conclusive',
          commitment: false,
          units: [
            { key: 'thanks' },
            {
              key: req.amazon ? 'invoiceAmazon' : 'invoiceShop',
              vars: { order: order!.number },
              basis: [order!.id],
            },
          ],
        },
        '收据由客户自己取，只有一种答法',
      );
    case 'wholesale_partnership':
      return single(
        {
          scheme: '转销售',
          replyType: 'progress',
          commitment: false,
          units: [
            { key: 'thanks' },
            { key: 'sales', action: { action: 'transfer_sales', target: null, amount: null } },
          ],
        },
        '批发与合作统一转销售同事',
      );
    case 'review_feedback':
      return single(
        {
          scheme: '感谢反馈',
          replyType: 'conclusive',
          commitment: false,
          units: [{ key: 'review' }, { key: 'reviewPass' }],
        },
        '评价与反馈只感谢、回应，不引导',
      );
    case 'product_inquiry':
    case 'purchase_inquiry':
      return single(
        {
          scheme: '直接回答',
          replyType: 'conclusive',
          commitment: false,
          units: [{ key: 'thanks' }, { key: 'inquiry', basis: kb }],
        },
        '按产品资料直接回答，只有一种答法',
        k ? null : KNOWLEDGE_GAP,
      );
    default:
      return single(
        {
          scheme: '先回复已收到',
          replyType: 'progress',
          commitment: false,
          units: [{ key: 'received' }],
        },
        '看不出具体诉求，先回复已收到',
        { missing: '看不出客户的具体诉求', nextStep: '读来信后改写，或转人工' },
      );
  }
}

/** submit_drafts 的应答 */
export function fakeDraft(user: string): DraftOutput {
  const req = readRequest(user);
  const drafted = req.reference ? referenceDraft(req) : pipelineDraft(req);
  return {
    versions: drafted.plans.map((plan) => renderVersion(plan, req, !req.reference)),
    singleReason: drafted.plans.length === 1 ? drafted.singleReason : null,
    uncertainty: drafted.uncertainty,
  };
}

// ---------------------------------------------------------------- 检查与改写

/** submit_draft_check 的应答：三项都不标 */
export function fakeDraftCheck(user: string): CheckDraftOutput {
  const drafts = untrusted(user, 'drafts');
  const labels = Array.isArray(drafts)
    ? drafts.flatMap((d) =>
        typeof d === 'object' && d !== null && typeof (d as { label?: unknown }).label === 'string'
          ? [(d as { label: string }).label]
          : [],
      )
    : [];
  return {
    versions: (labels.length > 0 ? labels : ['A']).map((label) => ({
      label: label as CheckDraftOutput['versions'][number]['label'],
      policy: [],
      unlabeled: [],
      tense: [],
    })),
  };
}

interface DraftView {
  readonly scheme?: string;
  readonly body?: string;
  readonly replyType?: ReplyType;
  readonly commitment?: boolean;
  readonly sentences?: DraftVersionOutput['sentences'];
  readonly actions?: readonly {
    id: string;
    action: DraftAction;
    target: string | null;
    amount: { amount: string } | null;
  }[];
}

/** 正文按句切（与回译同一个切法） */
const unitsOf = (paragraph: string) =>
  paragraph
    .split(/(?<=[.?!])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** submit_draft_rewrite 的应答：去掉检查标出的句子，动作行随句子去掉 */
export function fakeDraftRewrite(user: string): { version: DraftVersionOutput } {
  const view = (untrusted(user, 'draft') ?? {}) as DraftView;
  const problems = untrusted(user, 'problems');
  const excerpts = (Array.isArray(problems) ? problems : []).flatMap((p) =>
    Array.isArray((p as { findings?: unknown }).findings)
      ? (p as { findings: { excerpt?: unknown }[] }).findings.flatMap((f) =>
          typeof f.excerpt === 'string' && f.excerpt.trim() ? [f.excerpt.trim()] : [],
        )
      : [],
  );
  const flagged = (sentence: string) =>
    excerpts.some((e) => sentence.includes(e) || e.includes(sentence));
  const paragraphs = (view.body ?? '').split('\n\n');
  const kept = paragraphs
    .map((p) =>
      unitsOf(p)
        .filter((s) => !flagged(s))
        .join(' '),
    )
    .filter(Boolean);
  const body = kept.join('\n\n') || 'Thank you for your patience.';
  const sentences = (view.sentences ?? []).filter((s) => body.includes(s.text));
  const used = new Set(sentences.flatMap((s) => s.actions));
  return {
    version: {
      scheme: view.scheme ?? '改写',
      replyType: view.replyType ?? 'conclusive',
      commitment: view.commitment ?? false,
      body,
      sentences,
      actions: (view.actions ?? [])
        .filter((a) => used.has(a.id))
        .map((a) => ({
          id: a.id,
          action: a.action,
          target: a.target,
          amount: a.amount?.amount ?? null,
        })),
      missingFacts: [],
    },
  };
}

// ---------------------------------------------------------------- 回译

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const MATCHERS = (Object.values(PHRASES) as Phrase[]).flatMap((phrase) =>
  (['en', 'es'] as const).map((lang) => ({
    pattern: new RegExp(
      `^${escapeRegExp(phrase[lang]).replace(/\\\{(\w+)\\\}/g, (_, name: string) => `(?<${name}>.+?)`)}$`,
    ),
    zh: phrase.zh,
  })),
);

function backTranslateSentence(sentence: string): string | null {
  for (const { pattern, zh } of MATCHERS) {
    const found = pattern.exec(sentence);
    if (!found) continue;
    const groups = found.groups ?? {};
    return zh.replace(/\{(\w+)\}/g, (_, name: string) =>
      name === 'date' ? zhDate(groups.date ?? '') : (groups[name] ?? ''),
    );
  }
  return null;
}

/** submit_back_translation 的应答：句子出自上面的句式的逐句对回中文；一句也认不出为 null（交回 Fake 的默认值） */
export function fakeBackTranslation(reply: string): string | null {
  let known = 0;
  const paragraphs = reply
    .trim()
    .split(/\n{2,}/)
    .map((paragraph) =>
      paragraph
        .split('\n')
        .map((line) =>
          unitsOf(line)
            .map((sentence) => {
              const zh = backTranslateSentence(sentence);
              if (zh === null) return '（模拟）';
              known += 1;
              return zh;
            })
            .join(''),
        )
        .join('\n'),
    );
  return known > 0 ? paragraphs.join('\n\n') : null;
}
