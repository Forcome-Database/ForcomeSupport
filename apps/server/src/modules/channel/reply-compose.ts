import { withSignature, type ReplyLink } from '@forcome/contracts';

/*
 * 回复的组装（合并期待办 12，协调者 2026-12-06 定）：发信记录的纯文本与 HTML 都在这里拼，手写回复、AI 草稿、自动发送、绑定回复
 * 都经 channel.sendReply 走这一处——
 * - 顺序：正文 → 图片（素材库，按插入先后）→ 链接（白名单，按插入先后）→ 签名（正文之后空一行接店铺签名，签名留空不接）；
 * - 图片用 CID 内联（multipart/related）：HTML 里 <img src="cid:…">，纯文本写「[图：标题]」；图的字节在发信时按内容哈希读
 *   （integration 的 composeMail）；
 * - 没有插入图片与链接的回复只发纯文本（同第 09、10 张），有插入的另带 HTML。
 */

/** 内联的一张图（发信时按内容哈希读文件） */
export interface InlineImageRef {
  readonly cid: string;
  readonly filename: string;
  readonly contentType: string;
  readonly contentHash: string;
}

/** 组装用的一张图：内联引用与标题（纯文本与 alt 写它） */
export interface ComposeImage extends InlineImageRef {
  readonly title: string;
}

export interface ComposeReplyInput {
  readonly body: string;
  readonly images: readonly ComposeImage[];
  readonly links: readonly ReplyLink[];
  readonly signature: string | null;
}

/** 纯文本里一张图的写法 */
export function imagePlaceholder(title: string): string {
  return `[图：${title}]`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 一段纯文本写成 HTML 段落：空行分段，段内换行写 <br> */
function paragraphs(text: string): string[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => `<p>${part.split('\n').map(escapeHtml).join('<br>')}</p>`);
}

/** 拼出纯文本与 HTML（见文件头）；没有插入图片与链接时 html 为 null */
export function composeReply(input: ComposeReplyInput): { text: string; html: string | null } {
  const body = input.body.replace(/\r\n?/g, '\n').trimEnd();
  const blocks = [
    body,
    input.images.map((image) => imagePlaceholder(image.title)).join('\n'),
    input.links.map((link) => (link.text ? `${link.text}: ${link.url}` : link.url)).join('\n'),
  ].filter((block) => block.length > 0);
  const text = withSignature(blocks.join('\n\n'), input.signature);
  if (input.images.length === 0 && input.links.length === 0) return { text, html: null };
  const signature = input.signature?.trim();
  const html = [
    ...paragraphs(body),
    ...input.images.map(
      (image) =>
        `<p><img src="cid:${escapeHtml(image.cid)}" alt="${escapeHtml(image.title)}" style="max-width:100%;height:auto"></p>`,
    ),
    ...input.links.map(
      (link) => `<p><a href="${escapeHtml(link.url)}">${escapeHtml(link.text || link.url)}</a></p>`,
    ),
    ...(signature ? paragraphs(signature) : []),
  ].join('\n');
  return { text, html: `<div>\n${html}\n</div>` };
}

/** 图片的 Content-ID：素材编号 + 内容哈希前 12 位（同一封里不重，域名部分固定） */
export function inlineImageCid(code: string, contentHash: string): string {
  return `${code.toLowerCase()}.${contentHash.slice(0, 12)}@forcome-support`;
}

/** 附件文件名：素材编号 + 按类型的扩展名 */
export function inlineImageFilename(code: string, contentType: string): string {
  const extension: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
  };
  return `${code}.${extension[contentType] ?? 'img'}`;
}
