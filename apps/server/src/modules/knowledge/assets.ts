import type { AssetCard, AssetKind, AssetPicker, ConfigScope } from '@forcome/contracts';
import { asc, eq, inArray } from 'drizzle-orm';
import { scopeCovers, type DbExecutor, type ScopedStore } from '../core';
import { asset, assetImage as uploadedImage, type AssetStep } from './schema';

/*
 * 素材库的读接口（规格 3.7 `knowledge.asset`；合并期待办 12，P16 的素材管理在第 20 张）：
 * - assetPicker：K14「插入图片」弹窗——只列范围盖得住工单店铺的图片素材；按本工单推荐的排前（来信主题与正文里出现素材的匹配词，
 *   或来信的意图在素材的适用意图里），依据写在「按本工单推荐」后面（意图名由调用方给，排查主题取素材的）；其余按编号；
 * - assetsByIds：回复检查与发信按插入的素材 id 取素材（图片的哈希、类型与标题），查不到、不是图片、范围盖不住本店铺的由调用方判；
 * - assetImage：封面（第一步的图）的内容哈希与类型（GET /api/knowledge/assets/{id}/image 按它读文件）；uploadedAssetImage 按哈希取
 *   任一步的图（P16 素材管理，只认 asset_image 登记过的）。
 */

/** 一个素材（检查与发信用） */
export interface AssetRecord {
  readonly id: string;
  readonly code: string;
  readonly kind: AssetKind;
  readonly title: string;
  /** 图片素材的每一步（图与一句文字，按先后）；链接素材为空 */
  readonly steps: readonly AssetStep[];
  readonly url: string | null;
  readonly scope: ConfigScope;
}

const recordColumns = {
  id: asset.id,
  code: asset.code,
  kind: asset.kind,
  title: asset.title,
  steps: asset.steps,
  url: asset.url,
  platform: asset.platform,
  storeIds: asset.storeIds,
};

function toRecord(row: {
  id: string;
  code: string;
  kind: AssetKind;
  title: string;
  steps: AssetStep[];
  url: string | null;
  platform: ConfigScope['platform'];
  storeIds: string[];
}): AssetRecord {
  const { platform, storeIds, ...rest } = row;
  return { ...rest, scope: { platform, storeIds } };
}

/** 按 id 取素材（按传入的先后，查不到的不在结果里） */
export async function assetsByIds(db: DbExecutor, ids: readonly string[]): Promise<AssetRecord[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select(recordColumns)
    .from(asset)
    .where(inArray(asset.id, [...ids]));
  const byId = new Map(rows.map((row) => [row.id, toRecord(row)]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/** 能插进这个店铺的回复的图片素材：在素材库、是图片、范围盖得住店铺 */
export function insertableImage(record: AssetRecord | undefined, store: ScopedStore): boolean {
  return (
    record !== undefined &&
    record.kind === 'image' &&
    record.steps.length > 0 &&
    scopeCovers(record.scope, store)
  );
}

/** 各步图片合计的字节数（核对一封信的图片总大小，contracts REPLY_IMAGES_MAX_BYTES） */
export function assetBytes(record: Pick<AssetRecord, 'steps'>): number {
  return record.steps.reduce((sum, step) => sum + step.size, 0);
}

/** 封面的地址（选择器的卡片与回复框插入的图片卡） */
export function assetImageUrl(id: string): string {
  return `/api/knowledge/assets/${id}/image`;
}

/** 推荐的依据：来信（主题与正文）与来信的意图 */
export interface AssetHints {
  readonly text: string;
  readonly intent: string | null;
  /** 意图的中文名（「产品故障与使用问题」）；没有意图为 null */
  readonly intentLabel: string | null;
}

/** 匹配词在来信里出现没有：按词边界（多词的整段），不分大小写 */
function mentions(text: string, keyword: string): boolean {
  const escaped = keyword.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(text);
}

/** K14「插入图片」弹窗的素材（见文件头） */
export async function assetPicker(
  db: DbExecutor,
  store: ScopedStore,
  hints: AssetHints,
): Promise<AssetPicker> {
  const rows = await db
    .select({
      ...recordColumns,
      topic: asset.topic,
      keywords: asset.keywords,
      intents: asset.intents,
    })
    .from(asset)
    .where(eq(asset.kind, 'image'))
    .orderBy(asc(asset.code));
  const text = hints.text.toLowerCase();
  const usable = rows.filter((row) => insertableImage(toRecord(row), store));
  const byIntent = (row: (typeof rows)[number]) =>
    hints.intent !== null && row.intents.includes(hints.intent);
  const byText = (row: (typeof rows)[number]) =>
    row.keywords.some((keyword) => mentions(text, keyword));
  const recommended = usable.filter((row) => byIntent(row) || byText(row));
  const others = usable.filter((row) => !recommended.includes(row));
  const basis = [
    ...(hints.intentLabel && recommended.some(byIntent) ? [hints.intentLabel] : []),
    ...new Set(
      recommended
        .filter(byText)
        .map((row) => row.topic)
        .filter((topic): topic is string => Boolean(topic)),
    ),
  ];
  const card = (row: (typeof rows)[number]): AssetCard => ({
    id: row.id,
    code: row.code,
    kind: row.kind,
    title: row.title,
    imageUrl: row.kind === 'image' ? assetImageUrl(row.id) : null,
    url: row.url,
    topic: row.topic,
    bytes: assetBytes(row),
  });
  return {
    assets: [...recommended, ...others].map(card),
    recommendedIds: recommended.map((row) => row.id),
    basis,
  };
}

/** P18「覆盖项」的「素材 N」：限定到各店铺的素材数（全部店铺的素材不算覆盖，R-ST-04） */
export async function assetOverrideCounts(db: DbExecutor): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const row of await db.select({ storeIds: asset.storeIds }).from(asset)) {
    for (const storeId of row.storeIds) counts.set(storeId, (counts.get(storeId) ?? 0) + 1);
  }
  return counts;
}

/** 图片素材的封面（第一步的图：内容哈希与类型）；没有或不是图片为 null */
export async function assetImage(
  db: DbExecutor,
  id: string,
): Promise<{ contentHash: string; contentType: string } | null> {
  const [row] = await db
    .select({ steps: asset.steps })
    .from(asset)
    .where(eq(asset.id, id))
    .limit(1);
  const cover = row?.steps[0];
  return cover ? { contentHash: cover.contentHash, contentType: cover.contentType } : null;
}

/** 上传过的一张步骤图（按内容哈希）；没登记过的为 null */
export async function uploadedAssetImage(
  db: DbExecutor,
  contentHash: string,
): Promise<{ contentHash: string; contentType: string; size: number } | null> {
  const [row] = await db
    .select({
      contentHash: uploadedImage.contentHash,
      contentType: uploadedImage.contentType,
      size: uploadedImage.size,
    })
    .from(uploadedImage)
    .where(eq(uploadedImage.contentHash, contentHash))
    .limit(1);
  return row ?? null;
}
