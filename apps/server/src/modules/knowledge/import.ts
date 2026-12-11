import { businessDate } from '@forcome/calendar';
import {
  intentLabels,
  intents,
  knowledgeChannelLabels,
  knowledgeChannels,
  knowledgeDraftErrors,
  knowledgeLayerLabels,
  knowledgeLayers,
  replyLanguages,
  type Intent,
  type KnowledgeChannel,
  type KnowledgeDraft,
  type KnowledgeLayer,
  type ReplyLanguage,
} from '@forcome/contracts';
import { and, arrayContains, arrayOverlaps, eq, ne, sql } from 'drizzle-orm';
import { commandActor, recordAudit, transaction, type DbExecutor, type Runtime } from '../core';
import { listMembersWithRoles } from '../org';
import { entryLabel, insertEntry, knowledgeSnapshot, normalizeDraft } from './entries';
import { KNOWLEDGE_OWNER_ROLES } from './routes';
import { entry } from './schema';

/*
 * 批量导入知识条目（部署子命令 import-knowledge，AC-AI-40；PRD 14 节「知识准备」、R-KB-01，票 19 的 19-11；合并期待办 20）：
 * - 表格（.xlsx 或 UTF-8 的 .csv，由命令读成表头 + 各行）一行一条，列为 层、标题、正文、适用店铺、语言、渠道、适用意图、负责人、
 *   有效期（KNOWLEDGE_IMPORT_COLUMNS，按表头名认列，顺序不限，多出的列不管）；
 * - 先 --dry-run：逐行校验，只出导入报告（多少行、哪些行报错、为什么），不写库；知识库负责人核对签收后正式导入；
 * - 正式导入：每行一个事务，条目直接生效（第 1 版），每条记审计「批量导入」（setting.knowledge_import，来源部署命令）；嵌入不在命令里
 *   算，由 worker 的 knowledge.embed_entries 补（不挡导入，同手工新建）；
 * - 幂等：同一层、同一标题（不分大小写、去首尾空白）、同样的适用店铺、语言有重合的条目已经在库里（退回的除外），这一行跳过——
 *   改好表格重跑，已导入的行不会重复。表格里前后两行撞上同一条的，后一行报错。
 * 有报错的行不导入、其余照常导入，命令退出码为 1。不做界面导入。
 */

/** 表格的列（表头名） */
export const KNOWLEDGE_IMPORT_COLUMNS = [
  '层',
  '标题',
  '正文',
  '适用店铺',
  '语言',
  '渠道',
  '适用意图',
  '负责人',
  '有效期',
] as const;
type Column = (typeof KNOWLEDGE_IMPORT_COLUMNS)[number];
/** 不填也行的列（适用店铺、渠道、适用意图空为全部，有效期空为一年后）；其余列表头必须有 */
const OPTIONAL_COLUMNS: ReadonlySet<Column> = new Set(['适用店铺', '渠道', '适用意图', '有效期']);

/** 单元格的值（命令读表格给出：文字、数值、布尔、Excel 的日期单元格、空） */
export type KnowledgeImportCell = string | number | boolean | Date | null;

export interface KnowledgeImportSheet {
  /** 来源（文件名），写进报告 */
  readonly name: string;
  readonly header: readonly string[];
  readonly rows: readonly {
    /** 原表的行号 */
    readonly row: number;
    readonly cells: readonly KnowledgeImportCell[];
  }[];
}

/** 店铺的名字 → id（命令从 channel 取，knowledge 不依赖 channel） */
export interface KnowledgeImportReferences {
  readonly stores: readonly { readonly id: string; readonly name: string }[];
}

/** 名字 → id：店铺，与可选的负责人（客服主管、售后负责人、知识库负责人里在职的，同 P16 抽屉） */
interface References extends KnowledgeImportReferences {
  readonly owners: readonly { readonly id: string; readonly name: string }[];
}

/** 表格本身有问题（缺列）：一行也不导入 */
export class KnowledgeImportError extends Error {
  override readonly name = 'KnowledgeImportError';
}

export type KnowledgeImportOutcome = 'ready' | 'imported' | 'skipped' | 'failed';

export interface KnowledgeImportRow {
  readonly row: number;
  readonly title: string;
  readonly outcome: KnowledgeImportOutcome;
  /** 跳过的原因、报错的各列原因 */
  readonly notes: readonly string[];
}

export interface KnowledgeImportReport {
  readonly source: string;
  readonly dryRun: boolean;
  readonly rows: readonly KnowledgeImportRow[];
}

/** 列表单元格的分隔：顿号、逗号、分号、换行 */
const LIST_SEPARATOR = /[、,，;；\n]+/;
/** 写「全部」的列表单元格等于不限 */
const ALL = new Set(['全部', '全部店铺', '全部渠道', '全部意图', '全部语言', 'all']);
const LANGUAGE_NAMES: Record<string, ReplyLanguage> = {
  en: 'en',
  英: 'en',
  英语: 'en',
  english: 'en',
  es: 'es',
  西: 'es',
  西语: 'es',
  西班牙语: 'es',
  spanish: 'es',
  español: 'es',
};
const LONG_TERM = new Set(['长期', '长期有效']);

function textOf(cell: KnowledgeImportCell | undefined): string {
  if (cell === null || cell === undefined) return '';
  if (cell instanceof Date) return cell.toISOString().slice(0, 10);
  return String(cell).trim();
}

function listOf(cell: KnowledgeImportCell | undefined): string[] | 'all' {
  const text = textOf(cell);
  if (!text || ALL.has(text.toLowerCase())) return 'all';
  const items = text
    .split(LIST_SEPARATOR)
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length === 0 || items.some((item) => ALL.has(item.toLowerCase())) ? 'all' : items;
}

/** 按名称或代码认（不分大小写）；认不出的放 unknown */
function pick<T extends string>(
  items: readonly string[],
  lookup: (item: string) => T | undefined,
): { found: T[]; unknown: string[] } {
  const found: T[] = [];
  const unknown: string[] = [];
  for (const item of items) {
    const value = lookup(item);
    if (value === undefined) unknown.push(item);
    else if (!found.includes(value)) found.push(value);
  }
  return { found, unknown };
}

function byLabel<T extends string>(
  keys: readonly T[],
  labels: Record<T, string>,
): (item: string) => T | undefined {
  return (item) => {
    const lower = item.toLowerCase();
    return keys.find((key) => key === lower || labels[key] === item);
  };
}

/** 一年后的同一天（2 月 29 日取 2 月 28 日）：新建与导入的条目有效期默认 1 年（R-KB-01） */
export function oneYearAfter(date: string): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const next = month === 2 && day === 29 ? 28 : day;
  return `${year + 1}-${String(month).padStart(2, '0')}-${String(next).padStart(2, '0')}`;
}

/** 「有效期」一格：没填（取默认 1 年）、长期（null）、日期，或写错 */
type ValidityCell =
  | { readonly kind: 'default' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'date'; readonly date: string | null };

function dateOf(cell: KnowledgeImportCell | undefined): ValidityCell {
  if (cell === null || cell === undefined || textOf(cell) === '') return { kind: 'default' };
  // Excel 的日期单元格：exceljs 按 UTC 给出，年月日即原表看到的值
  if (cell instanceof Date) return { kind: 'date', date: cell.toISOString().slice(0, 10) };
  const text = textOf(cell);
  if (LONG_TERM.has(text)) return { kind: 'date', date: null };
  const found = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  if (!found) return { kind: 'invalid' };
  const iso = `${found[1]}-${found[2]!.padStart(2, '0')}-${found[3]!.padStart(2, '0')}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso
    ? { kind: 'invalid' }
    : { kind: 'date', date: iso };
}

const FIELD_COLUMNS: Record<string, Column> = {
  title: '标题',
  body: '正文',
  ownerId: '负责人',
  languages: '语言',
  validUntil: '有效期',
};

/** 一行 → 条目内容，或各列的错误 */
function draftOf(
  cells: (column: Column) => KnowledgeImportCell | undefined,
  refs: References,
  today: string,
): { draft: KnowledgeDraft } | { errors: string[] } {
  const errors: string[] = [];
  const layerText = textOf(cells('层'));
  const layer = byLabel<KnowledgeLayer>(knowledgeLayers, knowledgeLayerLabels)(layerText);
  if (!layerText)
    errors.push('层：请填写（产品事实表、政策规则、故障排查树、模板与素材、沉淀问答）');
  else if (!layer) errors.push(`层：不认识「${layerText}」`);

  const storeList = listOf(cells('适用店铺'));
  const stores =
    storeList === 'all'
      ? { found: [], unknown: [] }
      : pick(storeList, (name) => refs.stores.find((store) => store.name === name)?.id);
  if (stores.unknown.length > 0) errors.push(`适用店铺：没有「${stores.unknown.join('」「')}」`);

  const languageList = listOf(cells('语言'));
  const languages =
    languageList === 'all'
      ? { found: [...replyLanguages], unknown: [] }
      : pick(languageList, (name) => LANGUAGE_NAMES[name.toLowerCase()]);
  if (languages.unknown.length > 0)
    errors.push(`语言：不认识「${languages.unknown.join('」「')}」`);

  const channelList = listOf(cells('渠道'));
  const channels =
    channelList === 'all'
      ? { found: [], unknown: [] }
      : pick(channelList, byLabel<KnowledgeChannel>(knowledgeChannels, knowledgeChannelLabels));
  if (channels.unknown.length > 0) errors.push(`渠道：不认识「${channels.unknown.join('」「')}」`);
  // 两个渠道都选上等于不限
  const channelIds = channels.found.length === knowledgeChannels.length ? [] : channels.found;

  const intentList = listOf(cells('适用意图'));
  const picked =
    intentList === 'all'
      ? { found: [], unknown: [] }
      : pick(intentList, byLabel<Intent>(intents, intentLabels));
  if (picked.unknown.length > 0) errors.push(`适用意图：不认识「${picked.unknown.join('」「')}」`);

  const ownerName = textOf(cells('负责人'));
  const owner = refs.owners.find((member) => member.name === ownerName) ?? null;
  if (ownerName && !owner) {
    errors.push(`负责人：「${ownerName}」不是在职的客服主管、售后负责人或知识库负责人`);
  }

  const valid = dateOf(cells('有效期'));
  if (valid.kind === 'invalid') errors.push('有效期：写成 2027-03-31 这样的日期，或「长期」');
  if (valid.kind === 'date' && valid.date === null && layer === 'policy') {
    errors.push('有效期：政策规则必须有有效期');
  }

  if (!layer) return { errors };
  const draft = normalizeDraft({
    layer,
    title: textOf(cells('标题')),
    body: textOf(cells('正文')),
    storeIds: stores.found,
    languages: languages.found,
    channels: channelIds,
    intents: picked.found,
    ownerId: owner?.id ?? null,
    validUntil:
      valid.kind === 'default' ? oneYearAfter(today) : valid.kind === 'date' ? valid.date : null,
  });
  const fieldErrors = knowledgeDraftErrors(draft, { today });
  for (const [field, message] of Object.entries(fieldErrors)) {
    // 负责人写了但认不出、有效期格式不对的，上面已报
    if (field === 'ownerId' && ownerName) continue;
    if (
      field === 'validUntil' &&
      (valid.kind === 'invalid' || (valid.kind === 'date' && valid.date === null))
    )
      continue;
    errors.push(`${FIELD_COLUMNS[field] ?? field}：${message}`);
  }
  return errors.length > 0 ? { errors } : { draft };
}

/** 同一条的认法（见文件头「幂等」） */
const keyOf = (draft: KnowledgeDraft) =>
  [draft.layer, draft.title.trim().toLowerCase(), [...draft.storeIds].sort().join(',')].join('|');

/** 库里已有的同一条（退回的除外）；没有为 null */
async function existingOf(db: DbExecutor, draft: KnowledgeDraft) {
  const stores = [...new Set(draft.storeIds)];
  const [row] = await db
    .select({ id: entry.id, version: entry.version, status: entry.status })
    .from(entry)
    .where(
      and(
        eq(entry.layer, draft.layer),
        sql`lower(btrim(${entry.title})) = ${draft.title.trim().toLowerCase()}`,
        // 同样的店铺：个数相同、且都包含在内（店铺 id 不重复）
        sql`cardinality(${entry.storeIds}) = ${stores.length}`,
        stores.length === 0 ? undefined : arrayContains(entry.storeIds, stores),
        arrayOverlaps(entry.languages, [...draft.languages]),
        ne(entry.status, 'returned'),
      ),
    )
    .limit(1);
  return row ?? null;
}

const STATUS_WORDS: Record<string, string> = {
  active: '生效中',
  pending_review: '待审核',
  expired: '已过期',
  archived: '已停用',
};

/**
 * 导入（或试运行）一张表（见文件头）。缺列抛 KnowledgeImportError，一行也不导入；逐行的结果在报告里
 */
export async function importKnowledge(
  runtime: Runtime,
  sheet: KnowledgeImportSheet,
  refs: KnowledgeImportReferences,
  options: { readonly dryRun: boolean },
): Promise<KnowledgeImportReport> {
  const index = new Map<string, number>();
  sheet.header.forEach((name, i) => {
    if (name && !index.has(name)) index.set(name, i);
  });
  const missing = KNOWLEDGE_IMPORT_COLUMNS.filter(
    (column) => !OPTIONAL_COLUMNS.has(column) && !index.has(column),
  );
  if (missing.length > 0) {
    throw new KnowledgeImportError(
      `${sheet.name} 的表头缺少：${missing.join('、')}（列为 ${KNOWLEDGE_IMPORT_COLUMNS.join('、')}）`,
    );
  }
  const today = businessDate(runtime.clock.now());
  const references: References = {
    stores: refs.stores,
    owners: await listMembersWithRoles(runtime.db, KNOWLEDGE_OWNER_ROLES),
  };
  const seen = new Map<string, number>();
  const rows: KnowledgeImportRow[] = [];
  for (const row of sheet.rows) {
    const cells = (column: Column) => {
      const at = index.get(column);
      return at === undefined ? undefined : row.cells[at];
    };
    const title = textOf(cells('标题'));
    const parsed = draftOf(cells, references, today);
    if ('errors' in parsed) {
      rows.push({ row: row.row, title, outcome: 'failed', notes: parsed.errors });
      continue;
    }
    const { draft } = parsed;
    const key = keyOf(draft);
    const earlier = seen.get(key);
    if (earlier !== undefined) {
      rows.push({
        row: row.row,
        title,
        outcome: 'failed',
        notes: [`与第 ${earlier} 行是同一条（同一层、同一标题、同样的适用店铺）`],
      });
      continue;
    }
    seen.set(key, row.row);
    const existing = await existingOf(runtime.db, draft);
    if (existing) {
      rows.push({
        row: row.row,
        title,
        outcome: 'skipped',
        notes: [
          `库里已有这一条（${STATUS_WORDS[existing.status] ?? existing.status}，第 ${existing.version} 版）`,
        ],
      });
      continue;
    }
    if (options.dryRun) {
      rows.push({ row: row.row, title, outcome: 'ready', notes: [] });
      continue;
    }
    const outcome = await transaction(runtime, async (tx) => {
      // 并发跑了两次同一张表：事务里再看一次
      if (await existingOf(tx.db, draft)) return 'skipped' as const;
      const inserted = await insertEntry(tx, {
        content: draft,
        status: 'active',
        source: 'manual',
        changedByName: '批量导入',
      });
      // 只经部署子命令执行：审计来源记部署命令（合并期规格 3.1）
      await recordAudit(tx, commandActor, {
        action: 'setting.knowledge_import',
        objectType: 'setting',
        objectId: inserted.id,
        objectLabel: entryLabel(draft.title),
        after: await knowledgeSnapshot(tx.db, draft, 'active'),
      });
      return 'imported' as const;
    });
    rows.push({
      row: row.row,
      title,
      outcome,
      notes: outcome === 'skipped' ? ['库里已有这一条（导入期间刚写入）'] : [],
    });
  }
  return { source: sheet.name, dryRun: options.dryRun, rows };
}

const OUTCOME_WORDS: Record<KnowledgeImportOutcome, string> = {
  ready: '将导入',
  imported: '已导入',
  skipped: '跳过',
  failed: '没导入',
};

/** 导入报告（知识库负责人核对签收用）：总数一行，再逐行写结果与原因 */
export function formatKnowledgeImportReport(report: KnowledgeImportReport): string {
  const count = (outcome: KnowledgeImportOutcome) =>
    report.rows.filter((row) => row.outcome === outcome).length;
  const head = report.dryRun
    ? `知识条目导入报告（试运行，未写库）：${report.source}，共 ${report.rows.length} 行；将导入 ${count('ready')} 行，跳过 ${count('skipped')} 行，有错 ${count('failed')} 行`
    : `知识条目导入报告：${report.source}，共 ${report.rows.length} 行；已导入 ${count('imported')} 行（直接生效，每条记审计「批量导入」），跳过 ${count('skipped')} 行，没导入 ${count('failed')} 行`;
  const lines = report.rows.map((row) => {
    const title = row.title ? `「${row.title}」` : '（没有标题）';
    const notes = row.notes.length > 0 ? `：${row.notes.join('；')}` : '';
    return `第 ${row.row} 行${title} ${OUTCOME_WORDS[row.outcome]}${notes}`;
  });
  const tail = report.dryRun
    ? ['请知识库负责人核对上面每一行并签收，改好有错的行后去掉 --dry-run 正式导入。']
    : count('failed') > 0
      ? ['没导入的行改好后重跑同一张表，已导入的行会跳过。']
      : [];
  return [head, ...lines, ...tail].join('\n');
}
