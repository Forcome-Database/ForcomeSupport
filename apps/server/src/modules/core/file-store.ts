import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/*
 * 按内容哈希存文件（规格 3.5 `channel.attachment` 的写法；合并期待办 12 从 channel/attachments.ts 挪到 core，协调者 2026-12-06 定）：
 * 来信附件（channel）与素材库图片（knowledge.asset）用同一种写法、同一个卷——knowledge 在 channel 下层，不能反过来引 channel，
 * 所以放到两者都能用的 core。
 * - 文件在附件目录（runtime.attachmentDir，部署时是随备份的附件卷）下「哈希前两位/哈希」，同第 19 张恢复演练的布局；
 * - 先写临时文件再改名，写到一半断掉不会留下内容不对的文件；已有同名且大小对得上的不重写；
 * - 库里只记哈希、类型与大小，不存 bytea。
 */

/** 文件相对附件目录的路径：哈希前两位/哈希 */
export function storedFilePath(contentHash: string): string {
  return `${contentHash.slice(0, 2)}/${contentHash}`;
}

/** 内容的 SHA-256（小写十六进制） */
export function contentHashOf(content: Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

/** 写一个文件（已有且大小对得上的不重写）；先写临时文件再改名 */
export async function writeStoredFile(
  root: string,
  relativePath: string,
  content: Uint8Array,
): Promise<void> {
  const target = join(root, relativePath);
  const existing = await stat(target).catch(() => null);
  if (existing?.isFile() && existing.size === content.byteLength) return;
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content);
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** 按内容哈希存一份内容，返回哈希（同一份内容只存一个文件） */
export async function storeContent(root: string, content: Uint8Array): Promise<string> {
  const contentHash = contentHashOf(content);
  await writeStoredFile(root, storedFilePath(contentHash), content);
  return contentHash;
}

/** 按内容哈希读出文件；文件不在（卷没恢复、哈希写错）时抛 ENOENT */
export async function readStoredFile(root: string, contentHash: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(join(root, storedFilePath(contentHash))));
}
