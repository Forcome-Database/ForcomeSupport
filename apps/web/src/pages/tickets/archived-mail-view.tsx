import { archivedReasonLabels, type ArchivedMail } from '@forcome/contracts';
import { useQuery } from '@tanstack/react-query';
import { Archive, RefreshCw } from 'lucide-react';
import { EmptyState } from '@/components/empty-state';
import { ChoiceChip } from '@/components/filter-chip';
import { LoadError } from '@/components/load-error';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDayClock } from '@/lib/channel';
import { useCurrentMember } from '@/lib/current-member';
import { archivedMailQuery, restoreWithUndo, usePendingRestores } from './archived-mail';
import { ARCHIVED } from './p04-copy';

/*
 * P04 快捷视图「已归档来信」（原型 StatesInboxAI I33 ②；PRD P04 快捷视图、AC-TK-21、AC-TK-32；合并期待办 15）：
 * - 入口：筛选行最前的筛选芯片「快捷视图」，浮层里一项「已归档来信 N」；选中后芯片写「快捷视图：已归档来信 4」（I33 ② 的样子）。
 *   P04 完整版的快捷视图分段控件（全部 · 我的 · 未分配 · 2 小时内到期 · 待抽检 · 已归档来信）随第 56 张，那时这一项并进去。
 * - 打开后：芯片右侧说明「规则直接归档的平台通知、营销与垃圾 · 保留 30 天 · 客服主管与坐席可见」，下面的表格五列
 *   （发件人 · 主题 · 归档原因 · 到达 · 恢复成工单）。工单的筛选不作用于它。表格照原型 mtable()（同未归属店铺队列），
 *   列宽照 I33 的 190 / 自适应 / 100 / 90 / 120 换算（含单元格内边距，同 unassigned-queue.tsx：首尾列加 16 + 6，中间列加 12）。
 *   发件人写显示名，没有时写地址（原型「deals@promo-boost.io」）。
 */

/** 筛选行最前的快捷视图芯片：只有「已归档来信 N」一项，第一项「全部」回到全部工单 */
export function ArchivedViewChip({
  count,
  open,
  onToggle,
}: {
  count: number | null;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  return (
    <ChoiceChip
      label={ARCHIVED.chip}
      options={[{ value: 'archived', label: ARCHIVED.option(count) }]}
      selected={open ? 'archived' : undefined}
      onSelect={(value) => onToggle(value === 'archived')}
    />
  );
}

/** 打开时芯片右侧的说明 */
export function ArchivedViewNote() {
  return <span className="truncate text-12 text-muted-foreground">{ARCHIVED.note}</span>;
}

function MailRow({
  mail,
  onRestore,
}: {
  mail: ArchivedMail;
  onRestore: (mail: ArchivedMail) => void;
}) {
  const sender = mail.from.name || mail.from.address;
  return (
    <TableRow data-testid="archived-row">
      <TableCell className="py-2">
        <span
          className="block truncate text-13 font-semibold text-foreground"
          title={mail.from.address}
        >
          {sender}
        </span>
      </TableCell>
      <TableCell className="py-2">
        <span className="block truncate text-12 text-ink-2" title={mail.subject}>
          {mail.subject}
        </span>
      </TableCell>
      <TableCell className="py-2">
        <Badge tone="neutral">{archivedReasonLabels[mail.reason]}</Badge>
      </TableCell>
      <TableCell className="py-2">
        <span className="text-12 whitespace-nowrap text-muted-foreground tabular-nums">
          {formatDayClock(mail.receivedAt)}
        </span>
      </TableCell>
      <TableCell className="py-2 text-right">
        <Button size="sm" variant="ghost" onClick={() => onRestore(mail)}>
          <RefreshCw />
          {ARCHIVED.restore}
        </Button>
      </TableCell>
    </TableRow>
  );
}

const COLUMN_COUNT = ARCHIVED.columns.length + 1;

/** 表格（加载中两行骨架、为空写「没有已归档来信」） */
export function ArchivedTable({
  mails,
  onRestore,
}: {
  mails: readonly ArchivedMail[] | null;
  onRestore: (mail: ArchivedMail) => void;
}) {
  return (
    <Table
      aria-label={ARCHIVED.option(null)}
      aria-busy={mails === null}
      containerClassName="rounded-md"
    >
      <colgroup>
        <col className="w-53" />
        <col />
        <col className="w-28" />
        <col className="w-25.5" />
        <col className="w-35.5" />
      </colgroup>
      <TableHeader>
        <TableRow>
          {ARCHIVED.columns.map((title) => (
            <TableHead key={title} className="font-bold text-muted-foreground">
              {title}
            </TableHead>
          ))}
          <TableHead aria-label={ARCHIVED.restore} />
        </TableRow>
      </TableHeader>
      <TableBody>
        {mails === null ? (
          Array.from({ length: 2 }, (_, i) => (
            <TableRow key={i}>
              {Array.from({ length: COLUMN_COUNT }, (_, j) => (
                <TableCell key={j} className="py-3.5">
                  <Skeleton className="h-3.5 rounded-sm" />
                </TableCell>
              ))}
            </TableRow>
          ))
        ) : mails.length === 0 ? (
          <TableRow>
            <TableCell colSpan={COLUMN_COUNT} className="p-0">
              <EmptyState icon={Archive} title={ARCHIVED.empty} />
            </TableCell>
          </TableRow>
        ) : (
          mails.map((mail) => <MailRow key={mail.id} mail={mail} onRestore={onRestore} />)
        )}
      </TableBody>
    </Table>
  );
}

/** 打开「已归档来信」后的表格；撤销窗口里与提交中的来信不显示 */
export function ArchivedMailList() {
  const member = useCurrentMember();
  const list = useQuery(archivedMailQuery);
  const pending = usePendingRestores();
  if (list.isError) return <LoadError onRetry={() => void list.refetch()} />;
  const mails = list.data ? list.data.mails.filter((m) => !pending.has(m.id)) : null;
  return <ArchivedTable mails={mails} onRestore={(mail) => restoreWithUndo(mail, member.id)} />;
}

/** 芯片上的计数：列表里的来信，减去撤销窗口里与提交中的 */
export function useArchivedCount(enabled: boolean): number | null {
  const list = useQuery({ ...archivedMailQuery, enabled });
  const pending = usePendingRestores();
  if (!list.data) return null;
  return list.data.mails.filter((m) => !pending.has(m.id)).length;
}
