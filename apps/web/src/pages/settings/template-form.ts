import {
  type Platform,
  type ReplyLanguage,
  type ReplyLink,
  type StoreOption,
  type Template,
  type TemplateInput,
  type TemplatePurpose,
  templateVariables,
} from '@forcome/contracts';
import { DRAWER } from './k24-copy';

/*
 * K24 模板抽屉的表单值与提交内容（合并期待办 12）。必填、R-SL-05、纯文字与白名单都由保存时服务端逐项判（错误按字段一次列全），
 * 这里只管表单与接口之间的换算、插入变量与链接、编辑冲突时对方改了哪些项。
 */

/** 「渠道」下拉的值：全部（不限定平台）或某个平台 */
export type PlatformChoice = Platform | 'all';

export interface TemplateFormValues {
  name: string;
  purpose: TemplatePurpose;
  language: ReplyLanguage;
  platform: PlatformChoice;
  storeIds: string[];
  body: string;
}

export const TEMPLATE_FIELDS = [
  'name',
  'purpose',
  'language',
  'platform',
  'storeIds',
  'body',
] as const;
export type TemplateField = (typeof TEMPLATE_FIELDS)[number];

const FIELD_LABELS: Record<TemplateField, string> = {
  name: DRAWER.labels.name,
  purpose: DRAWER.labels.purpose,
  language: DRAWER.labels.language,
  platform: DRAWER.labels.platform,
  storeIds: DRAWER.labels.stores,
  body: DRAWER.labels.body,
};

export function emptyTemplateForm(): TemplateFormValues {
  return {
    name: '',
    purpose: 'progress',
    language: 'en',
    platform: 'all',
    storeIds: [],
    body: '',
  };
}

export function templateFormOf(template: Template): TemplateFormValues {
  return {
    name: template.name,
    purpose: template.purpose,
    language: template.language,
    platform: template.scope.platform ?? 'all',
    storeIds: [...template.scope.storeIds],
    body: template.body,
  };
}

export function templateInputOf(values: TemplateFormValues): TemplateInput {
  return {
    name: values.name,
    purpose: values.purpose,
    language: values.language,
    scope: {
      platform: values.platform === 'all' ? null : values.platform,
      storeIds: values.storeIds,
    },
    body: values.body,
  };
}

/** 渠道含亚马逊（全部或亚马逊）时只允许纯文字，「插入链接」置灰（K24） */
export function plainTextOnly(platform: PlatformChoice): boolean {
  return platform !== 'shopify';
}

/** 「适用店铺」下拉里能选的店铺：渠道限定了平台时只列该平台的店铺 */
export function storeChoicesFor(
  stores: readonly StoreOption[],
  platform: PlatformChoice,
): StoreOption[] {
  return platform === 'all' ? [...stores] : stores.filter((store) => store.platform === platform);
}

/** 改了渠道后，适用店铺里不属于该平台的去掉（查不到的店铺保留，交服务端判） */
export function storeIdsAfterPlatform(
  storeIds: readonly string[],
  platform: PlatformChoice,
  stores: readonly StoreOption[],
): string[] {
  if (platform === 'all') return [...storeIds];
  return storeIds.filter((id) => {
    const store = stores.find((s) => s.id === id);
    return !store || store.platform === platform;
  });
}

/** 在光标处插入一段文字（插入变量、插入链接），返回新正文与插入后光标的位置 */
export function insertAtCursor(
  text: string,
  selection: { readonly start: number; readonly end: number } | null,
  insert: string,
): { readonly text: string; readonly caret: number } {
  const start = Math.min(Math.max(selection?.start ?? text.length, 0), text.length);
  const end = Math.min(Math.max(selection?.end ?? start, start), text.length);
  return { text: text.slice(0, start) + insert + text.slice(end), caret: start + insert.length };
}

/** 插入链接在模板正文里的写法（模板是纯文字）：有显示文字写「显示文字 (网址)」，否则只写网址 */
export function templateLinkText(link: ReplyLink): string {
  return link.text ? `${link.text} (${link.url})` : link.url;
}

function sameStores(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/** 编辑冲突（G7）：对方改了哪些项，写字段名 */
export function changedTemplateFields(base: Template, latest: Template): string[] {
  const before = templateFormOf(base);
  const after = templateFormOf(latest);
  return TEMPLATE_FIELDS.filter((field) =>
    field === 'storeIds'
      ? !sameStores(before.storeIds, after.storeIds)
      : before[field] !== after[field],
  ).map((field) => FIELD_LABELS[field]);
}

/** 未保存的修改有几项（G8「有 N 项未保存的修改」） */
export function unsavedTemplateFieldCount(
  dirtyFields: Partial<Record<TemplateField, unknown>>,
): number {
  return TEMPLATE_FIELDS.filter((field) => dirtyFields[field]).length;
}

/** 接口的字段错误（400 fields）落到表单字段上：scope.platform → 渠道，scope.storeIds → 适用店铺 */
export function templateFieldOf(key: string): TemplateField | null {
  if (key === 'scope.platform') return 'platform';
  if (key === 'scope.storeIds' || key.startsWith('scope.storeIds.')) return 'storeIds';
  return (TEMPLATE_FIELDS as readonly string[]).includes(key) ? (key as TemplateField) : null;
}

/** P18「覆盖项」点进来时的店铺筛选：只列适用店铺里有这个店铺的模板 */
export function templatesForStore(
  templates: readonly Template[],
  storeId: string | undefined,
): Template[] {
  return storeId
    ? templates.filter((template) => template.scope.storeIds.includes(storeId))
    : [...templates];
}

/** 正文里要标出的一段（K24）：variable 为变量，error 为保存被拒时报错引着的片段 */
export interface TemplateBodyMark {
  readonly start: number;
  readonly end: number;
  readonly tone: 'variable' | 'error';
}

/**
 * K24 正文里的标注：变量每次出现都标浅主色；保存被拒时，报错里「」引着的片段（R-SL-05 的「by Friday」、纯文字的链接）在正文里
 * 第一次出现处标红色波浪线，片段不在正文里或与变量重叠时不标。按位置排。
 */
export function templateBodyMarks(body: string, error: string | undefined): TemplateBodyMark[] {
  const marks: TemplateBodyMark[] = [];
  for (const variable of templateVariables) {
    for (let at = body.indexOf(variable); at >= 0; at = body.indexOf(variable, at + 1)) {
      marks.push({ start: at, end: at + variable.length, tone: 'variable' });
    }
  }
  const excerpt = error?.match(/「(.+?)」/)?.[1];
  const at = excerpt ? body.indexOf(excerpt) : -1;
  if (excerpt && at >= 0) {
    const end = at + excerpt.length;
    if (!marks.some((mark) => mark.start < end && at < mark.end)) {
      marks.push({ start: at, end, tone: 'error' });
    }
  }
  return marks.sort((a, b) => a.start - b.start);
}
