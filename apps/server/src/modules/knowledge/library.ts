import {
  ASSET_IMAGE_MAX_BYTES,
  assetInputErrors,
  assetMessages,
  type AssetImageType,
  type AssetInput,
  type AssetUpdate,
  type LibraryAsset,
} from '@forcome/contracts';
import { desc, eq, inArray } from 'drizzle-orm';
import {
  announceChange,
  contentHashOf,
  FieldValidationError,
  OptimisticLockError,
  recordAudit,
  storedFilePath,
  transaction,
  updateWithVersion,
  writeStoredFile,
  type Actor,
  type DbExecutor,
  type Runtime,
  type Tx,
} from '../core';
import { asset, assetImage, type AssetStep } from './schema';

/*
 * P16 的素材管理（R-CC、K11、K29 ⑥；待办 20）：
 * - 先逐张上传步骤图（按内容哈希存进附件卷，登记在 asset_image），再保存素材：每一步一张图加一句文字，成对保存、步数一致；
 *   只认登记过的图，类型与大小以登记的为准；
 * - 编号自动取「IMG-」加三位序号（现有编号末尾数字里最大的加 1），不让人填；
 * - 图的类型按文件开头的字节认（不信浏览器报的）：只收 PNG、JPG、GIF、WebP——不收 SVG，它能带脚本。
 */

type AssetRow = typeof asset.$inferSelect;

/** 按文件开头的字节认图片类型；不是这四种为 null。四种各几个字节，不为它引一个库 */
export function sniffImageType(content: Uint8Array): AssetImageType | null {
  const starts = (...bytes: number[]) => bytes.every((byte, i) => content[i] === byte);
  const ascii = (from: number, to: number) => String.fromCharCode(...content.subarray(from, to));
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** 上传一张步骤图：存文件并登记，返回内容哈希；类型或大小不对抛 FieldValidationError */
export async function uploadAssetImage(
  runtime: Runtime,
  actor: Extract<Actor, { kind: 'member' }>,
  content: Uint8Array,
): Promise<string> {
  if (content.byteLength > ASSET_IMAGE_MAX_BYTES) {
    throw new FieldValidationError({ image: assetMessages.imageTooLarge });
  }
  const contentType = sniffImageType(content);
  if (!contentType) throw new FieldValidationError({ image: assetMessages.badImage });
  const contentHash = contentHashOf(content);
  await writeStoredFile(runtime.attachmentDir, storedFilePath(contentHash), content);
  await transaction(runtime, (tx) =>
    tx.db
      .insert(assetImage)
      .values({
        contentHash,
        contentType,
        size: content.byteLength,
        uploadedAt: tx.now,
        uploadedByName: actor.name,
      })
      .onConflictDoNothing(),
  );
  return contentHash;
}

/** 素材库（K11）：近 30 天引用次数多的在前，一样的最近改的在前；uses 为发出的回复里插了它的封数（由接口从 channel 取） */
export async function listLibrary(
  db: DbExecutor,
  uses: (ids: readonly string[]) => Promise<ReadonlyMap<string, number>>,
): Promise<LibraryAsset[]> {
  const rows = await db
    .select()
    .from(asset)
    .where(eq(asset.kind, 'image'))
    .orderBy(desc(asset.updatedAt), asset.code);
  const counts = await uses(rows.map((row) => row.id));
  const usesOf = (id: string) => counts.get(id) ?? 0;
  // 排序是稳定的：引用次数一样的保持查询里「最近改的在前」
  return [...rows]
    .sort((a, b) => usesOf(b.id) - usesOf(a.id))
    .map((row) => ({
      id: row.id,
      code: row.code,
      title: row.title,
      steps: row.steps.map((step) => ({
        imageHash: step.contentHash,
        fileName: step.fileName,
        text: step.text,
      })),
      scope: { platform: row.platform, storeIds: [...row.storeIds] },
      uses: usesOf(row.id),
      updatedBy: row.updatedByName,
      updatedAt: row.updatedAt.toISOString(),
      version: row.version,
    }));
}

function normalized(input: AssetInput): AssetInput {
  return {
    title: input.title.replace(/\s+/g, ' ').trim(),
    steps: input.steps.map((step) => ({
      ...step,
      text: step.text.replace(/\s+/g, ' ').trim(),
    })),
    scope: { platform: input.scope.platform, storeIds: [...new Set(input.scope.storeIds)] },
  };
}

/** 各步的图换成登记过的（类型、大小）；有没登记过的哈希按「还没有图片」报 */
async function resolveSteps(
  tx: Tx,
  input: AssetInput,
  fileNames: ReadonlyMap<string, string>,
): Promise<AssetStep[]> {
  const hashes = input.steps.flatMap((step) => step.imageHash ?? []);
  const images =
    hashes.length === 0
      ? []
      : await tx.db.select().from(assetImage).where(inArray(assetImage.contentHash, hashes));
  const byHash = new Map(images.map((image) => [image.contentHash, image]));
  const known = {
    ...input,
    steps: input.steps.map((step) => ({
      ...step,
      imageHash: step.imageHash && byHash.has(step.imageHash) ? step.imageHash : null,
    })),
  };
  const errors = assetInputErrors(known);
  if (Object.keys(errors).length > 0) throw new FieldValidationError(errors);
  return known.steps.map((step, index) => {
    const image = byHash.get(step.imageHash!)!;
    return {
      contentHash: image.contentHash,
      contentType: image.contentType,
      size: image.size,
      fileName: step.fileName?.trim() || fileNames.get(image.contentHash) || `step${index + 1}`,
      text: step.text,
    };
  });
}

/** 下一个素材编号 */
async function nextCode(tx: Tx): Promise<string> {
  // 同一时刻只有一个上传在取号；编号另有唯一约束兜底
  await tx.db.execute(`LOCK TABLE knowledge.asset IN SHARE ROW EXCLUSIVE MODE`);
  const rows = await tx.db.select({ code: asset.code }).from(asset);
  const numbers = rows.flatMap((row) => {
    const match = /(\d+)$/.exec(row.code);
    return match ? [Number(match[1])] : [];
  });
  return `IMG-${String(Math.max(0, ...numbers) + 1).padStart(3, '0')}`;
}

const snapshotOf = (row: Pick<AssetRow, 'title' | 'steps' | 'platform' | 'storeIds'>) => ({
  title: row.title,
  steps: row.steps.map((step) => step.text),
  platform: row.platform,
  storeIds: [...row.storeIds],
});

function assertStores(input: AssetInput, storeIds: ReadonlySet<string>): void {
  if (input.scope.storeIds.some((id) => !storeIds.has(id))) {
    throw new FieldValidationError({ storeIds: '有不存在的店铺' });
  }
}

/** 上传素材（K29 ⑥「保存」）：填错抛 FieldValidationError，不写数据；返回素材 id */
export async function createAsset(
  tx: Tx,
  actor: Extract<Actor, { kind: 'member' }>,
  raw: AssetInput,
  storeIds: ReadonlySet<string>,
): Promise<string> {
  const input = normalized(raw);
  assertStores(input, storeIds);
  const steps = await resolveSteps(tx, input, new Map());
  const [row] = await tx.db
    .insert(asset)
    .values({
      code: await nextCode(tx),
      kind: 'image',
      title: input.title,
      steps,
      platform: input.scope.platform,
      storeIds: input.scope.storeIds,
      createdAt: tx.now,
      updatedAt: tx.now,
      updatedByName: actor.name,
    })
    .returning();
  await announceChange(tx, { topic: 'knowledge' });
  await recordAudit(tx, actor, {
    action: 'setting.asset_create',
    objectType: 'setting',
    objectId: row!.id,
    objectLabel: `素材 · ${row!.code}`,
    after: snapshotOf(row!),
  });
  return row!.id;
}

/** 编辑素材：没有为 null；版本对不上 409 */
export async function updateAsset(
  tx: Tx,
  actor: Extract<Actor, { kind: 'member' }>,
  id: string,
  raw: AssetUpdate,
  storeIds: ReadonlySet<string>,
): Promise<string | null> {
  const [current] = await tx.db.select().from(asset).where(eq(asset.id, id)).limit(1);
  if (!current || current.kind !== 'image') return null;
  if (current.version !== raw.version) throw new OptimisticLockError('knowledge.asset', id);
  const input = normalized(raw);
  assertStores(input, storeIds);
  const steps = await resolveSteps(
    tx,
    input,
    new Map(current.steps.map((step) => [step.contentHash, step.fileName])),
  );
  const row = await updateWithVersion(
    tx,
    asset,
    { id, version: current.version },
    {
      title: input.title,
      steps,
      platform: input.scope.platform,
      storeIds: input.scope.storeIds,
      updatedAt: tx.now,
      updatedByName: actor.name,
    },
  );
  await announceChange(tx, { topic: 'knowledge' });
  await recordAudit(tx, actor, {
    action: 'setting.asset_update',
    objectType: 'setting',
    objectId: id,
    objectLabel: `素材 · ${row.code}`,
    before: snapshotOf(current),
    after: snapshotOf(row),
  });
  return id;
}
