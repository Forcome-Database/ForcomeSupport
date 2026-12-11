import { z } from 'zod';
import { platformLabels, platformSchema, type Platform, type Site } from './channel';

/*
 * 回复辅助（合并期第 9 片 ②，待办 12；PRD R-LG-03、R-ST-04、7.10 R-CC、E-22，原型 P01–P03、K14、K16、K24、I13、I32）：
 * 用中文写回复的译文与回译、店铺覆盖的适用范围、素材库选择器、链接白名单（K16）与模板（K24）。回复内容本身（正文、素材、链接）在 reply.ts。
 */

// ---------------------------------------------------------------- 适用范围（R-ST-04 三层取值）

/**
 * 一条配置的适用范围（协调者 2026-12-06 定，模板、链接白名单、素材三处共用一种写法）：
 * - 渠道：哪个平台的店铺（亚马逊 / Shopify），null 为全部——平台层；
 * - 适用店铺：指定的店铺，空为全部店铺——店铺层。
 * 两项都没限定的是全局层。对一张工单生效的是范围盖得住它店铺的那些条；单值项（模板、以后的 SLA、处理说明段）在盖得住的里面按
 * 店铺 > 平台 > 全局取一个（server core 的 config-scope.ts）。签名只有店铺层（channel.store.signature），不用这个写法
 */
export const configScopeSchema = z.object({
  platform: platformSchema.nullable(),
  storeIds: z.array(z.uuid()),
});
export type ConfigScope = z.infer<typeof configScopeSchema>;

/** 全局层：全部渠道、全部店铺 */
export const GLOBAL_CONFIG_SCOPE: ConfigScope = { platform: null, storeIds: [] };

/** 「适用店铺」没指定时的写法（K24 表格与抽屉、K16 白名单） */
export const ALL_STORES_LABEL = '全部店铺';
/** 「渠道」没限定时的写法（K24） */
export const ALL_PLATFORMS_LABEL = '全部';

/** 「渠道」一列的写法：全部 / 亚马逊 / Shopify */
export function scopePlatformLabel(platform: Platform | null): string {
  return platform ? platformLabels[platform] : ALL_PLATFORMS_LABEL;
}

/** 「适用店铺」一列的写法：全部店铺，或店铺名用顿号连起（K24「Forcome Direct、forcome.mx」）；查不到名字的写原值 */
export function scopeStoresLabel(
  storeIds: readonly string[],
  storeNames: ReadonlyMap<string, string>,
): string {
  if (storeIds.length === 0) return ALL_STORES_LABEL;
  return storeIds.map((id) => storeNames.get(id) ?? id).join('、');
}

// ---------------------------------------------------------------- 回复语言（R-LG-02）

/** 首批支持的回复语言（R-LG-02：英语、西班牙语），按下拉的顺序 */
export const replyLanguages = ['en', 'es'] as const;
export const replyLanguageSchema = z.enum(replyLanguages);
export type ReplyLanguage = z.infer<typeof replyLanguageSchema>;

/** 回复框「回复语言」下拉的写法（原型 P01–P03「English」「Español」） */
export const replyLanguageNames: Record<ReplyLanguage, string> = { en: 'English', es: 'Español' };

/** 语言的中文名：「用中文写，自动译成西班牙语」「西班牙语译文 · 将发送」、K24「语言」列 */
export const replyLanguageChineseNames: Record<ReplyLanguage, string> = {
  en: '英语',
  es: '西班牙语',
};

/**
 * 回复语言的默认值（R-LG-02：默认等于来信语言）：来信的原文语言是英语或西班牙语时取它；中文来信、还没译、或英西以外的，
 * 按工单站点（墨西哥站西班牙语，其余英语）
 */
export function defaultReplyLanguage(letterLanguage: string | null, site: Site): ReplyLanguage {
  const base = letterLanguage?.toLowerCase().split(/[-_]/)[0];
  if (base === 'en' || base === 'es') return base;
  return site === 'MX' ? 'es' : 'en';
}

// ---------------------------------------------------------------- 用中文写：译文与回译（R-LG-03、AC-AI-09）

/** 译文与回译各是界面一档的一次 translate 调用：30 秒、关思考（规格 3.8「界面一档的模型调用」，ADR 0012 第四批修订） */
export const REPLY_TRANSLATE_TIMEOUT_MS = 30_000;
/** 中文稿的长度上限（原型 StatesInbox「46 / 1000」） */
export const REPLY_CHINESE_MAX = 1000;
/** 停下输入这么久自动生成译文与回译（协调者 2026-12-06 定：约 1.5 秒或失焦） */
export const REPLY_TRANSLATE_IDLE_MS = 1500;

/** 生成译文与回译：中文稿与目标语言 */
export const replyTranslateRequestSchema = z.object({
  chinese: z.string().trim().min(1).max(REPLY_CHINESE_MAX),
  language: replyLanguageSchema,
});
export type ReplyTranslateRequest = z.infer<typeof replyTranslateRequestSchema>;

/** 译文（将发送的那份）、回译（只看译文译回的中文，供核对）与生成时刻（「10:22 生成 · 依据中文稿」） */
export const replyTranslationSchema = z.object({
  language: replyLanguageSchema,
  translation: z.string(),
  backTranslation: z.string(),
  generatedAt: z.iso.datetime(),
});
export type ReplyTranslation = z.infer<typeof replyTranslationSchema>;

/** 译文没有生成出来（超时、主备都不可用、调用出错，E-03）：503，界面就地写「AI 暂时没有生成出来」带「重试」，不影响直接用客户语言写 */
export const replyTranslateFailureSchema = z.object({
  error: z.literal('translation_unavailable'),
  message: z.string(),
});
export const REPLY_TRANSLATE_FAILED = 'AI 暂时没有生成出来';

/**
 * 用中文写的回复，采纳一律记「修改后」（R-LG-03、I32「用中文修改再回译发送的一律算『修改后』」）：用中文写或改过的直接是修改后；
 * 否则以发出的外文与原草稿比较（正文规范化后一字不差为原样采纳）。由第 22 张接到草稿的采纳记录上
 */
export function adoptionOf(input: {
  readonly draftBody: string;
  readonly sentBody: string;
  readonly writtenInChinese: boolean;
}): 'as_is' | 'edited' {
  if (input.writtenInChinese) return 'edited';
  const normalize = (text: string) =>
    text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.trimEnd())
      .join('\n')
      .trim();
  return normalize(input.draftBody) === normalize(input.sentBody) ? 'as_is' : 'edited';
}

// ---------------------------------------------------------------- 链接白名单（K16、R-CC、E-22）

/** 白名单的一个域名（K16）：域名与适用店铺（空为全部店铺；店铺层的覆盖，协调者 2026-12-06 定） */
export const linkWhitelistEntrySchema = z.object({
  domain: z.string(),
  storeIds: z.array(z.uuid()),
});
export type LinkWhitelistEntry = z.infer<typeof linkWhitelistEntrySchema>;

/** P19「渠道内容能力」页签（GET /api/settings/channel-content）：白名单按加入的先后 */
export const channelContentSettingsSchema = z.object({
  whitelist: z.array(linkWhitelistEntrySchema),
});
export type ChannelContentSettings = z.infer<typeof channelContentSettingsSchema>;

/**
 * 底部统一保存（K6，PUT /api/settings/channel-content）：加了哪些域名、删了哪些。按增删改，两个人同时改不同的域名互不覆盖；
 * 别人已加的同一域名报「已在白名单里」，别人已删的照删（没有可删的不算错）
 */
export const channelContentSaveSchema = z
  .object({
    add: z.array(linkWhitelistEntrySchema).max(50),
    remove: z.array(z.string()).max(50),
  })
  .refine((value) => value.add.length + value.remove.length > 0, { message: '没有要保存的改动' });
export type ChannelContentSave = z.infer<typeof channelContentSaveSchema>;

/** 链接与白名单的写法（K16、I13，PRD E-22） */
export const linkMessages = {
  /** 「添加域名」只收域名（K16） */
  domainOnly: '请只填域名，例如 forcome.com',
  /** 「添加域名」重复（K16） */
  duplicate: (domain: string) => `${domain} 已在白名单里`,
  /** 插入的链接不在白名单（I13、E-22） */
  notWhitelisted: (host: string) => `链接不在白名单：${host}。请从素材库选择或联系客服主管加白`,
  /** 网址写不成链接 */
  invalidUrl: '请填写完整网址，例如 https://forcome.com/support',
  /** 图片不在素材库（E-22：本机文件不能直接插入） */
  notInLibrary: '图片不在素材库：只能插入素材库图片；需要新图请联系知识库负责人上传',
  /** 亚马逊站内信（I13、AC-AI-06） */
  amazonUnsupported: '亚马逊站内信不支持图片和链接',
  /** 插入的图片加起来太大，一封信装不下（待办 20） */
  imagesTooLarge: '图片太大：一封回复里的图片合计不能超过 15 MB',
} as const;

/**
 * 一封回复里插入的图片合计的大小上限（待办 20，协调者 2026-12-11 定「超了在插入时就报」）：Gmail 与网易企业邮箱一封信连附件约
 * 25 MB，图片按 base64 编码发出约大 37%，另留出正文与信头，原始大小取 15 MB
 */
export const REPLY_IMAGES_MAX_BYTES = 15 * 1024 * 1024;

const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** 「添加域名」：规范成小写域名；不是纯域名（带协议、路径、端口，或写不成域名）为 null */
export function normalizeDomain(input: string): string | null {
  const value = input.trim().toLowerCase().replace(/\.$/, '');
  return DOMAIN_PATTERN.test(value) ? value : null;
}

/** 「添加域名」的校验：只填域名、不重复（同一域名在全部店铺与某个店铺各一条也算重复：一个域名只登记一次） */
export function whitelistDomainError(input: string, existing: readonly string[]): string | null {
  const domain = normalizeDomain(input);
  if (!domain) return linkMessages.domainOnly;
  if (existing.includes(domain)) return linkMessages.duplicate(domain);
  return null;
}

/** 网址规范成链接：没写协议的补 https://；只收 http 与 https；写不成的为 null */
export function parseLinkUrl(input: string): URL | null {
  const value = input.trim();
  if (!value || /\s/.test(value)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (!url.hostname.includes('.')) return null;
    return url;
  } catch {
    return null;
  }
}

/** 链接的主机（小写，去掉 www.）：报错里写它（「链接不在白名单：bit.ly」） */
export function linkHost(url: URL): string {
  return url.hostname.toLowerCase().replace(/^www\./, '');
}

/** 主机在不在白名单：域名本身或它的子域名（support.forcome.com 归 forcome.com） */
export function hostAllowed(host: string, domains: readonly string[]): boolean {
  const value = host.toLowerCase().replace(/\.$/, '');
  return domains.some((domain) => value === domain || value.endsWith(`.${domain}`));
}

/** 插入链接的校验（I13：输入框即时校验）：写不成链接、或不在对本工单生效的白名单里，返回报错；可插入为 null */
export function linkInsertError(input: string, domains: readonly string[]): string | null {
  const url = parseLinkUrl(input);
  if (!url) return linkMessages.invalidUrl;
  return hostAllowed(url.hostname, domains) ? null : linkMessages.notWhitelisted(linkHost(url));
}

/** 链接卡上的写法：去掉协议与末尾斜杠（原型「forcome.com/support/v2-filter」） */
export function linkDisplay(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
}

// ---------------------------------------------------------------- 素材库选择器（K14）

export const assetKinds = ['image', 'link'] as const;
export const assetKindSchema = z.enum(assetKinds);
export type AssetKind = z.infer<typeof assetKindSchema>;

/** 选择器里的一张素材卡：编号、名称、图（图片素材）或网址（链接素材）、排查主题 */
export const assetCardSchema = z.object({
  id: z.uuid(),
  /** 素材编号（IMG-V2-014） */
  code: z.string(),
  kind: assetKindSchema,
  title: z.string(),
  /** 图片的地址（GET /api/knowledge/assets/{id}/image）；链接素材为 null */
  imageUrl: z.string().nullable(),
  /** 链接素材的网址；图片素材为 null */
  url: z.string().nullable(),
  /** 排查主题（「吸力下降」）；没有为 null */
  topic: z.string().nullable(),
  /** 各步图片合计的字节数（插入时核对一封信的图片总大小）；链接素材为 0 */
  bytes: z.int().min(0),
});
export type AssetCard = z.infer<typeof assetCardSchema>;

/**
 * 「插入图片」弹窗（K14，GET /api/inbox/tickets/{number}/assets）：只列范围盖得住本工单店铺的图片素材，按本工单推荐的排前；
 * 推荐依据写在「按本工单推荐」后面（意图、排查主题）
 */
export const assetPickerSchema = z.object({
  assets: z.array(assetCardSchema),
  /** 推荐的素材 id（按推荐先后） */
  recommendedIds: z.array(z.uuid()),
  /** 「按本工单推荐」后的依据：意图名、排查主题 */
  basis: z.array(z.string()),
});
export type AssetPicker = z.infer<typeof assetPickerSchema>;

/** 回复框插入链接要的：对本工单生效的白名单域名（I13 即时校验） */
export const replyLinkRulesSchema = z.object({ domains: z.array(z.string()) });
export type ReplyLinkRules = z.infer<typeof replyLinkRulesSchema>;

// ---------------------------------------------------------------- 模板（K24）

/** 模板的用途（K24：进展回复 / 通知；签名不是模板，只在 P18 店铺抽屉维护，D-33 ②） */
export const templatePurposes = ['progress', 'notice'] as const;
export const templatePurposeSchema = z.enum(templatePurposes);
export type TemplatePurpose = z.infer<typeof templatePurposeSchema>;
export const templatePurposeLabels: Record<TemplatePurpose, string> = {
  progress: '进展回复',
  notice: '通知',
};

/** 正文里能插的变量（K24「插入变量」） */
export const templateVariables = ['{客户名}', '{订单号}', '{店铺名}'] as const;

export const TEMPLATE_NAME_MAX = 60;
export const TEMPLATE_BODY_MAX = 2000;

/** 一个模板（K24 表格与抽屉） */
export const templateSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  purpose: templatePurposeSchema,
  language: replyLanguageSchema,
  scope: configScopeSchema,
  body: z.string(),
  version: z.int().positive(),
  updatedAt: z.iso.datetime({ offset: true }),
  /** 最近一次保存的人；示例数据为 null（界面写「系统」） */
  updatedBy: z.string().nullable(),
});
export type Template = z.infer<typeof templateSchema>;

export const templateListSchema = z.object({ templates: z.array(templateSchema) });
export type TemplateList = z.infer<typeof templateListSchema>;

/** 新建与编辑提交的内容（形状宽松，必填与 R-SL-05 由服务端逐项判，错误按字段一次列全） */
export const templateInputSchema = z.object({
  name: z.string(),
  purpose: templatePurposeSchema,
  language: replyLanguageSchema,
  scope: configScopeSchema,
  body: z.string(),
});
export type TemplateInput = z.infer<typeof templateInputSchema>;
export const templateUpdateSchema = templateInputSchema.extend({ version: z.int().positive() });
export type TemplateUpdate = z.infer<typeof templateUpdateSchema>;

/** 模板保存的写法（K24 校验，PRD 设置 · 模板「校验」） */
export const templateMessages = {
  nameRequired: '请填写名称',
  bodyRequired: '请填写正文',
  nameTooLong: `名称最多 ${TEMPLATE_NAME_MAX} 个字`,
  bodyTooLong: `正文最多 ${TEMPLATE_BODY_MAX} 个字`,
  /** 进展回复不得含具体时刻、金额与承诺（R-SL-05；K24「进展回复不得含具体时刻：「by Friday」」） */
  progressTime: (excerpt: string) => `进展回复不得含具体时刻：「${excerpt}」`,
  progressAmount: (excerpt: string) => `进展回复不得含金额：「${excerpt}」`,
  progressPromise: (excerpt: string) => `进展回复不得含承诺：「${excerpt}」`,
  /** 渠道含亚马逊时只允许纯文字（K24「渠道含亚马逊时按纯文字保存，插入链接置灰。」） */
  plainTextOnly: (excerpt: string) => `渠道含亚马逊时只允许纯文字：「${excerpt}」`,
  /** 正文里有不认得的变量 */
  unknownVariable: (variable: string) =>
    `不认得的变量 ${variable}：只能用 ${templateVariables.join('、')}`,
} as const;

/** 按工单取模板（GET /api/inbox/tickets/{number}/templates）：每种用途 × 语言按店铺 > 平台 > 全局取一个，变量已代入 */
export const ticketTemplateSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  purpose: templatePurposeSchema,
  language: replyLanguageSchema,
  /** 变量代入后的正文 */
  body: z.string(),
});
export type TicketTemplate = z.infer<typeof ticketTemplateSchema>;
export const ticketTemplatesSchema = z.object({ templates: z.array(ticketTemplateSchema) });
export type TicketTemplates = z.infer<typeof ticketTemplatesSchema>;
