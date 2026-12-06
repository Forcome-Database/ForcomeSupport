import {
  actionExecutorLabel,
  actionPlatformLabels,
  actionPlatforms,
  actionRiskLevelLabels,
  type ActionExecutor,
  type ActionMapping,
  type ActionMappingRow,
  type ActionPlatform,
  type ActionRiskLevel,
} from '@forcome/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker } from '@tanstack/react-router';
import { Box, ChevronDown, CircleX, History, Link2, Shield, type LucideIcon } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { DisabledReason } from '@/components/disabled-reason';
import { EditConflictAlert, OverwriteDialog } from '@/components/edit-conflict';
import { IconTile } from '@/components/icon-tile';
import { LoadError } from '@/components/load-error';
import { SaveBar } from '@/components/save-bar';
import { SectionLabel } from '@/components/section-label';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { UnsavedChangesDialog } from '@/components/unsaved-changes-dialog';
import {
  actionMappingQuery,
  applyCellEdit,
  cellKey,
  conflictedCells,
  editsAfterReload,
  latestVersions,
  mappingChangeLines,
  mappingChangesOf,
  shownExecutor,
  type CellKey,
  type MappingEdits,
} from '@/lib/action-mapping';
import { api, ApiRequestError } from '@/lib/api';
import { formatClock } from '@/lib/channel';
import { useCurrentMember } from '@/lib/current-member';
import { dismissToast, showError, showSuccess } from '@/lib/notify';
import { pages } from '@/lib/pages';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { cn } from '@/lib/utils';
import { VIEW_AUDIT_LOG } from './p18-copy';
import { EDITED, SAVE_RESULT } from './p20-copy';
import {
  A11Y,
  CELL_MENU,
  CONFLICT,
  EXPLAIN,
  LEAVE,
  PAGE_DESCRIPTION,
  PAGE_TITLE,
  SAVE_BAR,
  TABLE,
} from './p22-copy';
import { SettingsHeader, SettingsLayout } from './settings-layout';

/*
 * P22 设置 · 动作映射（原型画板 SettingsActions；PRD P22、K6、K7 小样、G7、G8）：
 * 页头与右上「查看审计日志」、四项说明卡、映射表（统一动作 · 风险等级 · 亚马逊店铺 · Shopify 店铺 · 执行方式）、吸底保存栏。
 * 能改的格（经审批执行的写动作在接口上的格）点开下拉：只列该格的接口（渠道已连接时）与「人工操作清单」；平台不支持的格灰色删除线、
 * 悬停看原因；映射到的渠道连接异常时格里加红点「连接异常」。改过的格留在页面上、底部统一保存（记审计）；有格被别人改过时
 * 整批不保存，表上方给 G7 横幅（查看最新 / 覆盖保存）；有未保存的修改时离开本页先确认（G8）。
 */

const SAVE_TOAST = 'action-mapping-save';

/** 说明卡的四项（原型 p22_explain() 的图标 link、box、shield、x_c） */
const EXPLAIN_ICONS: Record<keyof typeof EXPLAIN, LucideIcon> = {
  platforms: Link2,
  yicang: Box,
  risk: Shield,
  unsupported: CircleX,
};

export function ActionsPage() {
  const me = useCurrentMember();
  const queryClient = useQueryClient();
  const mapping = useQuery(actionMappingQuery);
  const save = useMutation({ mutationFn: api.saveActionMapping, networkMode: 'always' });
  const [edits, setEdits] = useState<MappingEdits>(new Map());
  const [conflicts, setConflicts] = useState<string[] | null>(null);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const editsRef = useRef(edits);
  const versionsRef = useRef<ReadonlyMap<CellKey, number> | undefined>(undefined);
  useLayoutEffect(() => {
    editsRef.current = edits;
  });

  const data = mapping.data;
  const lines = data ? mappingChangeLines(edits, data) : [];

  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => edits.size > 0 && current.pathname !== next.pathname,
    enableBeforeUnload: edits.size > 0,
    withResolver: true,
  });
  const leaveAfterSave = useRef(false);
  function finishLeaving(succeeded: boolean) {
    if (!leaveAfterSave.current) return;
    leaveAfterSave.current = false;
    if (blocker.status !== 'blocked') return;
    if (succeeded) blocker.proceed();
    else blocker.reset();
  }

  function replaceEdits(next: MappingEdits) {
    editsRef.current = next;
    setEdits(next);
  }

  function discard() {
    replaceEdits(new Map());
    versionsRef.current = undefined;
    setConflicts(null);
    dismissToast(SAVE_TOAST);
  }

  async function submit() {
    const sent = editsRef.current;
    if (sent.size === 0 || !data) return;
    const summary = mappingChangeLines(sent, data).join(SAVE_BAR.separator);
    try {
      const latest = await save.mutateAsync(mappingChangesOf(sent, versionsRef.current));
      queryClient.setQueryData(actionMappingQuery.queryKey, latest);
      replaceEdits(editsAfterReload(editsRef.current, latest));
      versionsRef.current = undefined;
      setConflicts(null);
      dismissToast(SAVE_TOAST);
      showSuccess({
        title: SAVE_RESULT.savedTitle,
        description: SAVE_RESULT.savedDescription(
          summary,
          me.name,
          formatClock(new Date().toISOString()),
        ),
      });
      finishLeaving(true);
    } catch (error) {
      finishLeaving(false);
      if (endSessionIfUnauthenticated(queryClient, error)) return;
      if (error instanceof ApiRequestError && error.status === 409) {
        const latest = await queryClient.fetchQuery({ ...actionMappingQuery, staleTime: 0 });
        const names = conflictedCells(editsRef.current, latest);
        if (names.length > 0) {
          setConflicts(names);
          return;
        }
      }
      showError({
        id: SAVE_TOAST,
        action: SAVE_RESULT.failedAction,
        error,
        description: SAVE_RESULT.failedDescription,
        retry: submit,
      });
    }
  }

  /** 「覆盖保存」：被别人改过的格换上最新的版本号再提交 */
  function overwrite() {
    setConfirmOverwrite(false);
    const latest = queryClient.getQueryData(actionMappingQuery.queryKey);
    if (!latest) return;
    versionsRef.current = latestVersions(editsRef.current, latest);
    setConflicts(null);
    void submit();
  }

  const conflictInfo = conflicts && { who: CONFLICT.someone, at: null, fields: conflicts };

  return (
    <SettingsLayout
      footer={
        <SaveBar
          copy={SAVE_BAR}
          label={A11Y.saveBar}
          dirtyCount={edits.size}
          summary={lines.join(SAVE_BAR.separator)}
          saving={save.isPending}
          onDiscard={discard}
          onSave={() => void submit()}
        />
      }
    >
      <SettingsHeader
        title={PAGE_TITLE}
        description={PAGE_DESCRIPTION}
        actions={
          <Button variant="outline" asChild>
            <Link to={pages.audit.path}>
              <History />
              {VIEW_AUDIT_LOG}
            </Link>
          </Button>
        }
      />
      <ExplainCard />
      <section aria-label={A11Y.table} className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <SectionLabel>{TABLE.label}</SectionLabel>
            <span className="text-12 whitespace-nowrap text-muted-foreground">{TABLE.count}</span>
          </div>
          <span className="text-12 whitespace-nowrap text-subtle-foreground">{TABLE.yicang}</span>
        </div>
        {conflicts && conflictInfo && (
          <EditConflictAlert
            conflict={conflictInfo}
            onReload={() => {
              const latest = queryClient.getQueryData(actionMappingQuery.queryKey);
              if (latest) replaceEdits(editsAfterReload(editsRef.current, latest));
              versionsRef.current = undefined;
              setConflicts(null);
            }}
            onOverwrite={() => setConfirmOverwrite(true)}
          />
        )}
        {mapping.isPending ? (
          <Skeleton className="h-96 w-full rounded-lg" data-testid="action-mapping-loading" />
        ) : mapping.isError ? (
          <Card className="px-6 py-5">
            <LoadError onRetry={() => void mapping.refetch()} />
          </Card>
        ) : (
          <MappingTable
            mapping={mapping.data}
            edits={edits}
            onEdit={(row, platform, executor) =>
              replaceEdits(applyCellEdit(editsRef.current, row, platform, executor))
            }
          />
        )}
      </section>

      <OverwriteDialog
        conflict={conflictInfo}
        open={confirmOverwrite}
        onOpenChange={setConfirmOverwrite}
        pending={save.isPending}
        onConfirm={overwrite}
      />
      <UnsavedChangesDialog
        open={blocker.status === 'blocked'}
        onOpenChange={(open) => {
          if (!open && blocker.status === 'blocked') blocker.reset();
        }}
        description={LEAVE(edits.size)}
        onDiscard={() => {
          discard();
          if (blocker.status === 'blocked') blocker.proceed();
        }}
        onSaveAndLeave={() => {
          leaveAfterSave.current = true;
          void submit();
        }}
      />
    </SettingsLayout>
  );
}

/** 说明卡（原型 p22_explain()）：四项并排，每项 28 的浅灰图标块 + 13 / 600 标题 + 12 次要色说明 */
function ExplainCard() {
  const item = (key: keyof typeof EXPLAIN, body: ReactNode) => {
    const Icon = EXPLAIN_ICONS[key];
    return (
      <div key={key} className="flex items-start gap-2.5">
        <IconTile icon={Icon} tone="muted" size="sm" />
        <div className="flex min-w-0 flex-col gap-0.75">
          <div className="text-13 font-semibold text-foreground">{EXPLAIN[key].title}</div>
          {body}
        </div>
      </div>
    );
  };
  const muted = (text: string) => <p className="text-12 text-muted-foreground">{text}</p>;
  return (
    <Card className="grid grid-cols-4 gap-5 px-4 py-3.5" data-testid="action-mapping-explain">
      {item('platforms', muted(EXPLAIN.platforms.description))}
      {item('yicang', muted(EXPLAIN.yicang.description))}
      {item(
        'risk',
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            {(['read_only', 'low', 'high', 'by_send_mode'] as const).map((level) => (
              <RiskTag key={level} level={level} />
            ))}
          </div>
          {muted(EXPLAIN.risk.description)}
        </div>,
      )}
      {item(
        'unsupported',
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <UnsupportedTag />
            <span className="text-12 whitespace-nowrap text-muted-foreground">
              {EXPLAIN.unsupported.hint}
            </span>
          </div>
          {muted(EXPLAIN.unsupported.description)}
        </div>,
      )}
    </Card>
  );
}

/** 风险等级（原型 risk_tag()）：高风险黄标签、低风险淡标签，只读与按发送方式只写字 */
function RiskTag({ level }: { level: ActionRiskLevel }) {
  const label = actionRiskLevelLabels[level];
  if (level === 'high') return <Badge tone="warning">{label}</Badge>;
  if (level === 'low') return <Badge tone="muted">{label}</Badge>;
  return <span className="text-12 whitespace-nowrap text-muted-foreground">{label}</span>;
}

/** 平台不支持（原型 unsupported()）：灰底、最浅的次要色、删除线 */
function UnsupportedTag() {
  return (
    <span className="inline-flex rounded-sm bg-secondary px-1.75 text-11 leading-4.5 font-medium whitespace-nowrap text-subtle-foreground line-through">
      {TABLE.unsupported}
    </span>
  );
}

/** 一格的执行方式标签：接口为浅主色，系统内备注与人工操作清单为灰（原型 ACTION_MAP 的色调） */
function executorTone(executor: ActionExecutor) {
  return executor === 'system' || executor === 'manual_task' ? 'neutral' : 'accent';
}

function MappingTable({
  mapping,
  edits,
  onEdit,
}: {
  mapping: ActionMapping;
  edits: MappingEdits;
  onEdit: (row: ActionMappingRow, platform: ActionPlatform, executor: ActionExecutor) => void;
}) {
  return (
    <Table>
      <colgroup>
        <col className="w-50" />
        <col className="w-35" />
        <col />
        <col />
        <col className="w-70" />
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>{TABLE.columns.action}</TableHead>
          <TableHead>{TABLE.columns.risk}</TableHead>
          <TableHead>{TABLE.columns.amazon}</TableHead>
          <TableHead>{TABLE.columns.shopify}</TableHead>
          <TableHead>{TABLE.columns.execution}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {mapping.rows.map((row) => (
          <TableRow key={row.action} data-testid="action-mapping-row">
            <TableCell
              className={cn(
                'text-13 font-semibold whitespace-nowrap',
                // 改过的行：行首警示色条（同 P20，K6 ③）
                actionPlatforms.some((platform) => edits.has(cellKey(row.action, platform))) &&
                  'shadow-[inset_3px_0_0_var(--warning)]',
              )}
            >
              {row.label}
            </TableCell>
            <TableCell>
              <RiskTag level={row.riskLevel} />
            </TableCell>
            {actionPlatforms.map((platform) => (
              <TableCell key={platform}>
                <MappingCell row={row} platform={platform} edits={edits} onEdit={onEdit} />
              </TableCell>
            ))}
            <TableCell className="text-13 text-ink-2">{row.execution}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** 一格：平台不支持的删除线（悬停写原因）；能改的点开下拉；渠道连接异常加红点标签 */
function MappingCell({
  row,
  platform,
  edits,
  onEdit,
}: {
  row: ActionMappingRow;
  platform: ActionPlatform;
  edits: MappingEdits;
  onEdit: (row: ActionMappingRow, platform: ActionPlatform, executor: ActionExecutor) => void;
}) {
  const cell = row[platform];
  if (cell.executor === 'unsupported') {
    return (
      <DisabledReason reason={cell.unsupportedReason}>
        <UnsupportedTag />
      </DisabledReason>
    );
  }
  const executor = shownExecutor(edits, row, platform);
  const label = actionExecutorLabel(row.action, platform, executor);
  const dirty = edits.has(cellKey(row.action, platform));
  const tone = executorTone(executor);
  return (
    <div className="flex items-center gap-1.5" data-testid={`cell-${row.action}-${platform}`}>
      {cell.editable ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`${CELL_MENU.title(row.label, actionPlatformLabels[platform])}：${label}`}
              className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Badge tone={tone} className="cursor-pointer">
                {label}
                <ChevronDown aria-hidden className="size-3" strokeWidth={2} />
              </Badge>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-65">
            <div className="px-2.5 pt-1 pb-1.5 text-12 font-semibold text-muted-foreground">
              {CELL_MENU.title(row.label, actionPlatformLabels[platform])}
            </div>
            <DropdownMenuRadioGroup
              value={executor}
              onValueChange={(value) => onEdit(row, platform, value as ActionExecutor)}
            >
              {cell.options.map((option) => (
                <DropdownMenuRadioItem key={option.executor} value={option.executor}>
                  {option.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <p className="px-2.5 pt-1.5 pb-1 text-12 text-muted-foreground">{CELL_MENU.note}</p>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Badge tone={tone}>{label}</Badge>
      )}
      {dirty && (
        <Badge tone="warning" dot>
          {EDITED}
        </Badge>
      )}
      {cell.connection === 'abnormal' && (
        <Badge tone="danger" dot>
          {TABLE.abnormal}
        </Badge>
      )}
    </div>
  );
}
