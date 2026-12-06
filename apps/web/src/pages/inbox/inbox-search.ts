import {
  DEFAULT_INBOX_SEGMENT,
  inboxSegmentSchema,
  ticketNumberSchema,
  type InboxQueueQuery,
  type InboxSegment,
} from '@forcome/contracts';
import { z } from 'zod';

/**
 * 收件箱地址栏里的条件（TanStack Router 按它校验，ADR 0007）：分段（没写为默认的需处理）、只看我的（mine=1）与选中的工单
 * （ticket=工单号，协调者 2026-12-05：刷新、分享链接都回到同一张）。写错的丢掉。顶栏店铺范围不在这里（随顶栏，lib/topbar-store.ts）。
 */
export const inboxSearchSchema = z.object({
  segment: inboxSegmentSchema.optional().catch(undefined),
  mine: z.coerce.number().pipe(z.literal(1)).optional().catch(undefined),
  ticket: ticketNumberSchema.optional().catch(undefined),
});
export type InboxSearch = z.infer<typeof inboxSearchSchema>;

/** 地址栏 + 顶栏店铺 → 队列接口的条件（默认分段不写，与接口的默认一致） */
export function queueQueryOf(search: InboxSearch, store: string | undefined): InboxQueueQuery {
  return {
    ...(search.segment && search.segment !== DEFAULT_INBOX_SEGMENT
      ? { segment: search.segment }
      : {}),
    ...(search.mine ? { mine: '1' as const } : {}),
    ...(store ? { store } : {}),
  };
}

/** 当前分段（没写为需处理） */
export function segmentOf(search: InboxSearch): InboxSegment {
  return search.segment ?? DEFAULT_INBOX_SEGMENT;
}

/**
 * 队列刷新后选中哪一张（协调者 2026-12-05 定）：
 * - 按工单号保持：选中的还在列表里就不动——实时刷新、重新排序时不跳到新的第一行；
 * - 选中的离开了当前分段（上一次的列表里有它、这一次没有）才改选这时的第一行；
 * - 没有选中的（刚进来、切了分段或「只看我的」）自动选第一行；列表为空为不选；
 * - 选中的不在列表里、上一次也没有它（打开分享的链接、刷新时它在别的分段）：照旧选它，中栏显示这张。
 * 自己的操作不跳（合并期待办 14，协调者定 B，依据原型 I23 ①：标记后中栏仍是这张、状态写「已解决」、撤销浮层在右下）：
 * - 因用户自己在这张工单上的操作（标记解决、标记无需回复、改派、转客服主管）而离开当前分段时，中栏留在这张、显示新状态，
 *   直到用户自己切走；撤销窗口过去也不自动跳。队列里这一行照常按分段移出。
 * - 别人的操作、新来信等外部变化让它离开分段时，仍按上面改选第一行。
 * - 「发送后自动打开下一张」照原型不变（原型明写的例外，见 inbox-page.tsx）。
 * 自动选中只改地址栏、取工单详情，没有副作用（不加编辑锁、不记查看、不改已读；见 inbox-page.tsx 的说明）。
 *
 * @param selected 地址栏里选中的工单号
 * @param numbers 这一次队列的工单号（已排好）
 * @param previous 上一次显示的队列的工单号；还没显示过为空
 * @param kept 因用户自己的操作留在中栏的工单号（inbox-page.tsx 的 useSelectionHold）；没有为空
 */
export function nextSelection(
  selected: string | undefined,
  numbers: readonly string[],
  previous: readonly string[] | null,
  kept: string | null = null,
): string | undefined {
  if (selected !== undefined) {
    if (numbers.includes(selected)) return selected;
    if (selected === kept) return selected;
    const left = previous?.includes(selected) ?? false;
    if (!left) return selected;
  }
  return numbers[0];
}
