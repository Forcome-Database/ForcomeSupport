import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Attachment as ParsedAttachment } from 'postal-mime';
import type { DbExecutor, Tx } from '../core';
import { attachment, messageAttachment } from './schema';

/*
 * 来信附件的存储（规格 3.5 `channel.attachment`，待办 09）：入库一封来信时把它的附件存成文件、记进库。
 * - 按内容的 SHA-256 去重：同一份内容（几封信带同一张图、同一封信发到几个店铺邮箱）只存一个文件、一行 attachment；
 *   信与附件的对应（文件名、在信里的顺序、内联还是附件）各记一行 message_attachment；
 * - 文件在附件目录（runtime.attachmentDir，部署时是随备份的附件卷）下「哈希前两位/哈希」，同第 19 张恢复演练的布局；
 *   先写临时文件再改名，写到一半断掉不会留下内容不对的文件；已有同名且大小对得上的不重写；
 * - 只存来信（客户发来的附件要在 P01、P02、P05 显示与下载，第 14 张）；「已发送」里我方发出的、同一封信的其余副本、
 *   归档的平台通知与营销不存（规格「只为 T0 时未关闭工单的来信与上线后的来信存附件」：入库时还不知道工单关没关，
 *   回放的来信一律存，多存不少存）；
 * - 记 MIME 类型（小写，信里没写为 application/octet-stream）与大小，供下载与预览的白名单（第 14 张）。
 * 文件写在事务里、行写在同一事务：事务回滚时留下的文件没有行指向它，下次入库同一内容时照样复用（按哈希），不影响正确性。
 */

const FALLBACK_TYPE = 'application/octet-stream';

/** 附件文件相对附件目录的路径：哈希前两位/哈希 */
export function attachmentStoragePath(contentHash: string): string {
  return `${contentHash.slice(0, 2)}/${contentHash}`;
}

/** 内容的 SHA-256（小写十六进制） */
export function contentHashOf(content: Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

function bytesOf(content: ParsedAttachment['content']): Uint8Array {
  if (typeof content === 'string') return new Uint8Array(Buffer.from(content, 'utf8'));
  return new Uint8Array(content);
}

/** 写一个附件文件（已有且大小对得上的不重写）；先写临时文件再改名 */
async function writeOnce(root: string, relativePath: string, content: Uint8Array): Promise<void> {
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

/** 解析出来的一封信里要存的附件（postal-mime 的 attachments，含内联图片与退信报告里的各段） */
export async function storeMessageAttachments(
  tx: Tx,
  attachmentDir: string,
  messageId: string,
  attachments: readonly ParsedAttachment[],
): Promise<number> {
  let position = 0;
  for (const part of attachments) {
    const content = bytesOf(part.content);
    const contentHash = contentHashOf(content);
    const storagePath = attachmentStoragePath(contentHash);
    const contentType = part.mimeType?.toLowerCase() || FALLBACK_TYPE;
    await writeOnce(attachmentDir, storagePath, content);
    await tx.db
      .insert(attachment)
      .values({
        contentHash,
        contentType,
        size: content.byteLength,
        storagePath,
        createdAt: tx.now,
      })
      .onConflictDoNothing({ target: attachment.contentHash });
    const [stored] = await tx.db
      .select({ id: attachment.id })
      .from(attachment)
      .where(eq(attachment.contentHash, contentHash))
      .limit(1);
    await tx.db.insert(messageAttachment).values({
      messageId,
      position,
      attachmentId: stored!.id,
      filename: part.filename?.trim() ?? '',
      contentType,
      inline: part.disposition === 'inline' || part.related === true,
      contentId: part.contentId?.replace(/^<|>$/g, '') || null,
    });
    position += 1;
  }
  return position;
}

/** 一封信的附件（按在信里的顺序）：文件名、类型、大小、内容哈希与存储路径 */
export interface MessageAttachmentInfo {
  readonly attachmentId: string;
  readonly filename: string;
  readonly contentType: string;
  readonly size: number;
  readonly contentHash: string;
  readonly storagePath: string;
  readonly inline: boolean;
  readonly contentId: string | null;
}

export async function listMessageAttachments(
  db: DbExecutor,
  messageId: string,
): Promise<MessageAttachmentInfo[]> {
  return db
    .select({
      attachmentId: attachment.id,
      filename: messageAttachment.filename,
      contentType: messageAttachment.contentType,
      size: attachment.size,
      contentHash: attachment.contentHash,
      storagePath: attachment.storagePath,
      inline: messageAttachment.inline,
      contentId: messageAttachment.contentId,
    })
    .from(messageAttachment)
    .innerJoin(attachment, eq(attachment.id, messageAttachment.attachmentId))
    .where(eq(messageAttachment.messageId, messageId))
    .orderBy(asc(messageAttachment.position));
}

/** 附件条的一项（合并期待办 14，I24 ③）：在信里的序号、文件名、类型与大小 */
export interface MessageAttachmentEntry {
  readonly position: number;
  readonly filename: string;
  readonly contentType: string;
  readonly size: number;
}

/** 几封信的附件（按信分组、按在信里的顺序）；没有附件的信不在结果里 */
export async function listAttachmentsOfMessages(
  db: DbExecutor,
  messageIds: readonly string[],
): Promise<Map<string, MessageAttachmentEntry[]>> {
  const grouped = new Map<string, MessageAttachmentEntry[]>();
  if (messageIds.length === 0) return grouped;
  const rows = await db
    .select({
      messageId: messageAttachment.messageId,
      position: messageAttachment.position,
      filename: messageAttachment.filename,
      contentType: messageAttachment.contentType,
      size: attachment.size,
    })
    .from(messageAttachment)
    .innerJoin(attachment, eq(attachment.id, messageAttachment.attachmentId))
    .where(inArray(messageAttachment.messageId, [...messageIds]))
    .orderBy(asc(messageAttachment.messageId), asc(messageAttachment.position));
  for (const { messageId, ...entry } of rows) {
    const list = grouped.get(messageId) ?? [];
    list.push(entry);
    grouped.set(messageId, list);
  }
  return grouped;
}

/** 打开的一个附件：附件条的那一项与文件内容的流（下载与预览接口按它返回） */
export interface OpenedAttachment extends MessageAttachmentEntry {
  readonly stream: ReadableStream<Uint8Array>;
}

/**
 * 按信与序号打开一个附件（合并期待办 14：P01、P02、P05 的下载与预览）。调用方先按店铺范围核过这封信所在的工单；
 * 没有这个附件或文件不在了为 null
 */
export async function openMessageAttachment(
  db: DbExecutor,
  attachmentDir: string,
  messageId: string,
  position: number,
): Promise<OpenedAttachment | null> {
  const [row] = await db
    .select({
      position: messageAttachment.position,
      filename: messageAttachment.filename,
      contentType: messageAttachment.contentType,
      size: attachment.size,
      storagePath: attachment.storagePath,
    })
    .from(messageAttachment)
    .innerJoin(attachment, eq(attachment.id, messageAttachment.attachmentId))
    .where(
      and(eq(messageAttachment.messageId, messageId), eq(messageAttachment.position, position)),
    )
    .limit(1);
  if (!row) return null;
  const path = join(attachmentDir, row.storagePath);
  const file = await stat(path).catch(() => null);
  if (!file?.isFile()) return null;
  const { storagePath: _path, ...entry } = row;
  return {
    ...entry,
    stream: Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>,
  };
}
