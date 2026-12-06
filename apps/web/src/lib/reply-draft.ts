/*
 * 回复框草稿的自动保存（G8，合并期待办 10）：草稿类不拦截离开，写的内容随输入存在本机（localStorage），按成员与工单分开，离开后保留
 * 7 天，下次打开这张工单时恢复；发出后清掉。只存在本机（断网横幅「回复草稿已保存在本机」同一个口径，ADR 0007 修订：第 9 片落地）：
 * 不上服务端，换一台电脑不跟过去。localStorage 不可用（隐私模式、配额满）时不保存，不影响写回复。
 */

/** 保留多久（G8「离开后保留 7 天」） */
export const REPLY_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const PREFIX = 'forcome.reply-draft.v1:';

interface StoredDraft {
  readonly body: string;
  /** 最后一次保存的时刻（毫秒） */
  readonly savedAt: number;
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function replyDraftKey(memberId: string, ticketNumber: string): string {
  return `${PREFIX}${memberId}:${ticketNumber}`;
}

function parse(raw: string | null): StoredDraft | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<StoredDraft>;
    return typeof value.body === 'string' && typeof value.savedAt === 'number'
      ? { body: value.body, savedAt: value.savedAt }
      : null;
  } catch {
    return null;
  }
}

/** 这张工单存着的草稿（过了 7 天的删掉、按没有） */
export function loadReplyDraft(
  memberId: string,
  ticketNumber: string,
  now = Date.now(),
): string | null {
  const store = storage();
  if (!store) return null;
  const key = replyDraftKey(memberId, ticketNumber);
  const draft = parse(store.getItem(key));
  if (!draft) return null;
  if (now - draft.savedAt >= REPLY_DRAFT_TTL_MS) {
    store.removeItem(key);
    return null;
  }
  return draft.body;
}

/** 保存（空白的当作清掉） */
export function saveReplyDraft(
  memberId: string,
  ticketNumber: string,
  body: string,
  now = Date.now(),
): void {
  const store = storage();
  if (!store) return;
  const key = replyDraftKey(memberId, ticketNumber);
  try {
    if (body.trim() === '') store.removeItem(key);
    else store.setItem(key, JSON.stringify({ body, savedAt: now } satisfies StoredDraft));
  } catch {
    // 配额满：这次不保存，写回复照常
  }
}

export function clearReplyDraft(memberId: string, ticketNumber: string): void {
  storage()?.removeItem(replyDraftKey(memberId, ticketNumber));
}

/** 删掉所有过了 7 天的草稿（打开收件箱时顺手清一次，免得本机越攒越多） */
export function purgeExpiredReplyDrafts(now = Date.now()): void {
  const store = storage();
  if (!store) return;
  const expired: string[] = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const draft = parse(store.getItem(key));
    if (!draft || now - draft.savedAt >= REPLY_DRAFT_TTL_MS) expired.push(key);
  }
  for (const key of expired) store.removeItem(key);
}
