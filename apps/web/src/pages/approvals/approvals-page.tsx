import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { CircleCheck, Info } from 'lucide-react';
import { EmptyState } from '@/components/empty-state';
import { LoadError } from '@/components/load-error';
import { PageHead } from '@/components/page-head';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsCount, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  activeApprovalTab,
  approvalsSearchSchema,
  approvalTabCountsQuery,
  manualTasksQuery,
  visibleApprovalTabs,
  type ApprovalTab,
} from '@/lib/approvals';
import { useCurrentMember } from '@/lib/current-member';
import { pages } from '@/lib/pages';
import { ManualTaskCard } from './manual-task-card';
import {
  FILING_NOTE,
  MANUAL_EMPTY,
  ORDER_HINT,
  PAGE_TITLE,
  TAB_LABELS,
  TAB_NOT_YET,
} from './p15-copy';

/**
 * P15 审批（原型画板 Actions；PRD P15、4.1）：待办 23 换掉开发占位页，搭页头与页签条，接上「人工操作清单」页签。
 * - 页头：标题「审批」，右侧说明「含报备的由客服主管审批，时限 4 小时」；页签条右侧写处理顺序（原型 kbd_tabs()）；
 * - 页签按角色（A8）：能审批的四个都有，坐席只有「我发起的」「人工操作清单」；选中的页签记在地址参数 tab 里；
 * - 「待我审批」「我发起的」由待办 24 接上，「已处理」由待办 53 接上，接上之前页签里只写一行；右栏的执行日志与规则摘要随「待我审批」一起接；
 * - 「人工操作清单」：指派给我、还没结束的清单按截止先后排（A6 卡）。
 */
export function ApprovalsPage() {
  const member = useCurrentMember();
  const navigate = useNavigate();
  const search = approvalsSearchSchema.parse(useSearch({ strict: false }));
  const tabs = visibleApprovalTabs(member);
  const active = activeApprovalTab(tabs, search.tab);
  const counts = useQuery(approvalTabCountsQuery);

  const count = (tab: ApprovalTab): number | null => {
    if (!counts.data) return null;
    if (tab === 'awaiting') return counts.data.awaitingMe;
    if (tab === 'manual') return counts.data.manualTasks;
    return null;
  };

  return (
    <Tabs
      value={active}
      onValueChange={(value) =>
        void navigate({
          to: pages.approvals.path,
          search: { tab: value as ApprovalTab },
          replace: true,
        })
      }
      className="flex min-h-0 flex-1 flex-col"
    >
      <PageHead
        title={PAGE_TITLE}
        actions={
          <span className="flex items-center gap-1.5 text-12 text-muted-foreground">
            <Info aria-hidden className="size-3.5 text-subtle-foreground" strokeWidth={2} />
            {FILING_NOTE}
          </span>
        }
        tabs={
          <div className="flex items-center justify-between gap-4 border-b">
            <TabsList className="border-b-0">
              {tabs.map((tab) => {
                const n = count(tab);
                return (
                  <TabsTrigger key={tab} value={tab}>
                    {TAB_LABELS[tab]}
                    {n !== null && <TabsCount>{n}</TabsCount>}
                  </TabsTrigger>
                );
              })}
            </TabsList>
            <span className="text-12 whitespace-nowrap text-subtle-foreground">{ORDER_HINT}</span>
          </div>
        }
      />
      <div className="flex min-h-0 flex-1 gap-4 overflow-auto px-6 py-3.5">
        {tabs.map((tab) => (
          <TabsContent key={tab} value={tab} className="flex min-w-0 flex-1 flex-col gap-2.5">
            {tab === 'manual' ? (
              <ManualTaskList />
            ) : (
              <p className="text-13 text-muted-foreground" data-testid="approvals-tab-not-yet">
                {TAB_NOT_YET[tab]}
              </p>
            )}
          </TabsContent>
        ))}
      </div>
    </Tabs>
  );
}

/** 「人工操作清单」页签：加载、失败、空与清单卡 */
function ManualTaskList() {
  const query = useQuery(manualTasksQuery);
  if (query.isPending) {
    return (
      <div aria-busy className="flex flex-col gap-2.5" data-testid="manual-tasks-loading">
        {[0, 1].map((i) => (
          <Card key={i} className="gap-3 px-4.5 py-3.5">
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-16 w-full" />
          </Card>
        ))}
      </div>
    );
  }
  if (query.isError) {
    return (
      <Card className="px-6 py-5">
        <LoadError onRetry={() => void query.refetch()} />
      </Card>
    );
  }
  if (query.data.items.length === 0) {
    return (
      <Card className="px-6 py-5" data-testid="manual-tasks-empty">
        <EmptyState
          icon={CircleCheck}
          title={MANUAL_EMPTY.title}
          description={MANUAL_EMPTY.description}
        />
      </Card>
    );
  }
  return (
    <div className="flex flex-col gap-2.5" data-testid="manual-tasks">
      {query.data.items.map((item) => (
        <ManualTaskCard key={item.id} item={item} />
      ))}
    </div>
  );
}
