import {
  CALL_RECORDS_PAGE_PATH,
  callRecordsSearch,
  type ModelPausePreview,
  type ModelSettings,
  type ModelUse,
  type ModelUseEdit,
  type ModelUseRow,
} from '@forcome/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker } from '@tanstack/react-router';
import { ChevronRight, Clock, History, Lock, Pencil, RefreshCw } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { EditConflictAlert, OverwriteDialog } from '@/components/edit-conflict';
import { LoadError } from '@/components/load-error';
import { SaveBar } from '@/components/save-bar';
import { SectionLabel } from '@/components/section-label';
import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
} from '@/components/ui/alert-dialog';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { UnsavedChangesDialog } from '@/components/unsaved-changes-dialog';
import { api, ApiRequestError, NetworkError } from '@/lib/api';
import { formatClock } from '@/lib/channel';
import { useCurrentMember } from '@/lib/current-member';
import { modelSettingsQuery } from '@/lib/models';
import { dismissToast, showError, showNeutral, showSuccess, showWarning } from '@/lib/notify';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { ModelDrawer } from './model-drawer';
import {
  applyModelEdit,
  changedFieldCount,
  changeLines,
  conflictsOf,
  editOf,
  editsAfterReload,
  editsAfterSave,
  editsWithLatestVersions,
  modelChangesOf,
  type ModelEdits,
} from './model-edits';
import { ModelsTable } from './models-table';
import {
  A11Y,
  BANNER,
  CALL_RECORDS,
  CONFLICT,
  LEAVE,
  NOTES,
  PAGE_DESCRIPTION,
  PAGE_TITLE,
  PAUSE_CONFIRM,
  SAVE_BAR,
  SAVE_RESULT,
  TABLE,
  modelUseName,
} from './p25-copy';
import { SettingsHeader, SettingsLayout } from './settings-layout';

/*
 * P25 设置 · 模型（PRD P25、K28、K6、G7、G8；原型画板 SettingsModels，合并期待办 07）：
 * 页头右上「查看调用记录」进 P26 的 K26 抽屉（不带预置筛选）；主模型熔断的用途各一条警示横幅（右侧「查看失败记录」带该用途与只看失败，
 * 地址由 contracts 的 callRecordsSearch 生成）；用途表 11 行，行尾「编辑」打开 K28 抽屉，「确定」后的改动留在页面上，由吸底保存栏统一保存（K6）。
 * 保存前先问「会暂停哪些已放开的意图与已升档的格」（K28 二次确认；第 47、51 张接上前接口为空，不弹）。
 * 有用途刚被别人保存过时整批不保存，表格上方给 G7 横幅（查看最新 / 覆盖保存）；有未保存的修改时离开本页先确认（G8）。
 * 断网与重试照 P20（K6）：断网时保留修改、恢复后自动重试一次。
 */

const SAVE_TOAST = 'models-save';
const OFFLINE_TOAST = 'models-save-offline';
const NO_EDITS: ModelEdits = new Map();

/** 主模型熔断的横幅（原型 p25() 的 banner）：备用能用时「已切到备用」，不能用时「排队重试」 */
function BreakerBanner({ row }: { row: ModelUseRow }) {
  const breaker = row.breaker;
  if (!breaker) return null;
  const at = formatClock(breaker.openedAt);
  const probe = formatClock(breaker.probeAt);
  const onFallback = row.status.kind === 'fallback' && row.fallbackModel !== null;
  return (
    <Alert
      tone="warning"
      title={
        onFallback
          ? BANNER.fallbackTitle(row.use, at, row.fallbackModel ?? '')
          : BANNER.openTitle(row.use, at)
      }
      description={
        onFallback
          ? BANNER.fallbackDescription(row.use, breaker.reason, probe)
          : BANNER.openDescription(row.use, breaker.reason, probe)
      }
      action={
        <Button variant="text-link" size="text" className="gap-1" asChild>
          <Link
            to={CALL_RECORDS_PAGE_PATH}
            search={callRecordsSearch({ uses: [row.use], failedOnly: true })}
          >
            {BANNER.failedRecords}
            <ChevronRight className="size-3.5" />
          </Link>
        </Button>
      }
    />
  );
}

/** 表下三条说明（原型 p25() 的 notes） */
function Notes() {
  const lines = [
    { icon: Clock, text: NOTES.timeouts },
    { icon: RefreshCw, text: NOTES.failures },
    { icon: Lock, text: NOTES.intents },
  ];
  return (
    <div className="flex flex-col gap-1.5">
      {lines.map(({ icon: Icon, text }) => (
        <div key={text} className="flex items-start gap-1.5">
          <Icon aria-hidden className="mt-px size-3.5 shrink-0 text-subtle-foreground" />
          <p className="text-12 leading-normal text-muted-foreground">{text}</p>
        </div>
      ))}
    </div>
  );
}

/** 保存后会暂停的意图与格（K28 二次确认，写法照 K21 ③：标题与说明、两种情形各一条警示横幅、取消 · 保存） */
function PauseConfirmDialog({
  preview,
  pending,
  onCancel,
  onConfirm,
}: {
  preview: ModelPausePreview | null;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const labels = (kind: ModelPausePreview['items'][number]['kind']) =>
    (preview?.items ?? []).filter((item) => item.kind === kind).map((item) => item.label);
  const intents = labels('intent');
  const cells = labels('cell');
  return (
    <AlertDialog
      open={preview !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent className="w-115">
        <AlertDialogHeader title={PAUSE_CONFIRM.title} description={PAUSE_CONFIRM.description} />
        <AlertDialogBody className="flex flex-col gap-2">
          {intents.length > 0 && (
            <Alert
              tone="warning"
              title={PAUSE_CONFIRM.intentsTitle}
              description={PAUSE_CONFIRM.intentsDescription(intents)}
            />
          )}
          {cells.length > 0 && (
            <Alert
              tone="warning"
              title={PAUSE_CONFIRM.cellsTitle}
              description={PAUSE_CONFIRM.cellsDescription(cells)}
            />
          )}
        </AlertDialogBody>
        <AlertDialogFooter>
          <AlertDialogCancel>
            <Button type="button" variant="outline" autoFocus>
              {PAUSE_CONFIRM.cancel}
            </Button>
          </AlertDialogCancel>
          <Button type="button" loading={pending} onClick={onConfirm}>
            {PAUSE_CONFIRM.confirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ModelsPage() {
  const me = useCurrentMember();
  const queryClient = useQueryClient();
  const settings = useQuery(modelSettingsQuery);
  const [edits, setEdits] = useState<ModelEdits>(NO_EDITS);
  const [editing, setEditing] = useState<ModelUse | null>(null);
  const [conflicts, setConflicts] = useState<ModelUse[] | null>(null);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [pausePreview, setPausePreview] = useState<ModelPausePreview | null>(null);
  const [checking, setChecking] = useState(false);
  /** 断网时等网络恢复后自动重试（K6） */
  const [waitingOnline, setWaitingOnline] = useState(false);
  // 断网时要立即失败（交给 K6 的断网处理），不能像 TanStack Query 默认的那样暂停到恢复联网
  const save = useMutation({ mutationFn: api.saveModelSettings, networkMode: 'always' });
  /** 重试提交的是重试那一刻页面上的修改（同 P20） */
  const editsRef = useRef(edits);
  useLayoutEffect(() => {
    editsRef.current = edits;
  });

  const data = settings.data;
  const rows = data?.rows ?? [];
  const dirtyCount = changedFieldCount(edits, rows);
  const summary = changeLines(edits, rows).join(SAVE_BAR.separator);

  // G8：有未保存的修改时离开本页先确认；地址栏参数的变化不算离开
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => dirtyCount > 0 && current.pathname !== next.pathname,
    enableBeforeUnload: dirtyCount > 0,
    withResolver: true,
  });
  /** 「保存并离开」：保存成功后再放行 */
  const leaveAfterSave = useRef(false);

  function finishLeaving(succeeded: boolean) {
    if (!leaveAfterSave.current) return;
    leaveAfterSave.current = false;
    if (blocker.status !== 'blocked') return;
    if (succeeded) blocker.proceed();
    else blocker.reset();
  }

  function replaceEdits(next: ModelEdits) {
    editsRef.current = next;
    setEdits(next);
  }

  function saved(latest: ModelSettings, sent: ModelEdits, lines: string, retried: boolean) {
    queryClient.setQueryData(modelSettingsQuery.queryKey, latest);
    replaceEdits(editsAfterSave(editsRef.current, sent, latest.rows));
    setConflicts(null);
    setWaitingOnline(false);
    dismissToast(SAVE_TOAST);
    dismissToast(OFFLINE_TOAST);
    const at = formatClock(latest.now);
    if (retried) {
      showNeutral({
        title: SAVE_RESULT.retriedTitle,
        description: SAVE_RESULT.retriedDescription(at, lines),
      });
    } else {
      showSuccess({
        title: SAVE_RESULT.savedTitle,
        description: SAVE_RESULT.savedDescription(lines, me.name, at),
      });
    }
    finishLeaving(true);
  }

  /** 保存冲突（409）：取最新的配置，标出哪些用途被别人先保存了（G7）；对不出来时按失败处理 */
  async function showConflicts(error: unknown) {
    const latest = await queryClient.fetchQuery({ ...modelSettingsQuery, staleTime: 0 });
    const found = conflictsOf(editsRef.current, latest.rows);
    if (found.length > 0) {
      setConflicts(found);
      return;
    }
    showError({
      id: SAVE_TOAST,
      action: SAVE_RESULT.failedAction,
      error,
      description: SAVE_RESULT.failedDescription,
      retry: () => saveOnce(false),
    });
  }

  /** 会话结束、冲突、断网在页面上处理，返回 true；其余（含 400 的字段说明）交给失败浮层 */
  function handledOnPage(error: unknown): boolean {
    if (endSessionIfUnauthenticated(queryClient, error)) return true;
    if (error instanceof NetworkError && !navigator.onLine) {
      showWarning({
        id: OFFLINE_TOAST,
        title: SAVE_RESULT.offlineTitle,
        description: SAVE_RESULT.offlineDescription,
        pending: SAVE_RESULT.waiting,
      });
      setWaitingOnline(true);
      return true;
    }
    if (error instanceof ApiRequestError && error.status === 409) {
      void showConflicts(error);
      return true;
    }
    return false;
  }

  async function saveOnce(retried: boolean) {
    const sent = editsRef.current;
    if (sent.size === 0) return;
    const lines = changeLines(sent, rows).join(SAVE_BAR.separator);
    try {
      saved(await save.mutateAsync(modelChangesOf(sent)), sent, lines, retried);
    } catch (error) {
      if (handledOnPage(error)) {
        finishLeaving(false);
        return;
      }
      throw error;
    }
  }

  function failed(error: unknown) {
    finishLeaving(false);
    dismissToast(OFFLINE_TOAST);
    showError({
      id: SAVE_TOAST,
      action: SAVE_RESULT.failedAction,
      error,
      description: SAVE_RESULT.failedDescription,
      retry: () => saveOnce(false),
    });
  }

  async function submit(retried = false) {
    try {
      await saveOnce(retried);
    } catch (error) {
      failed(error);
    }
  }

  /** 「保存」：先问会暂停哪些意图与格，有就二次确认（K28），没有直接保存 */
  async function requestSave() {
    if (editsRef.current.size === 0) return;
    setChecking(true);
    try {
      const preview = await api.modelPausePreview(modelChangesOf(editsRef.current));
      if (preview.items.length > 0) {
        setPausePreview(preview);
        return;
      }
    } catch (error) {
      if (!handledOnPage(error)) failed(error);
      else finishLeaving(false);
      return;
    } finally {
      setChecking(false);
    }
    await submit();
  }

  // 断网后等网络恢复，自动重试一次（K6）
  const retryWhenOnline = useEffectEvent(() => {
    setWaitingOnline(false);
    void submit(true);
  });
  useEffect(() => {
    if (!waitingOnline) return;
    const online = () => retryWhenOnline();
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, [waitingOnline]);

  function discard() {
    replaceEdits(NO_EDITS);
    setConflicts(null);
    setWaitingOnline(false);
    dismissToast(SAVE_TOAST);
    dismissToast(OFFLINE_TOAST);
  }

  /** 「覆盖保存」：冲突的用途改用最新的行版本再提交 */
  function overwrite() {
    setConfirmOverwrite(false);
    const latest = queryClient.getQueryData(modelSettingsQuery.queryKey);
    if (!conflicts || !latest) return;
    replaceEdits(editsWithLatestVersions(editsRef.current, latest.rows));
    setConflicts(null);
    void submit();
  }

  const conflictInfo = conflicts && { who: CONFLICT.who, at: null, fields: [] };
  const editingRow = editing ? rows.find((row) => row.use === editing) : undefined;
  const broken = rows.filter((row) => row.breaker !== null);

  return (
    <SettingsLayout
      footer={
        <SaveBar
          copy={SAVE_BAR}
          label={A11Y.saveBar}
          dirtyCount={dirtyCount}
          summary={summary}
          saving={save.isPending || checking || waitingOnline}
          onDiscard={discard}
          onSave={() => void requestSave()}
        />
      }
    >
      <SettingsHeader
        title={PAGE_TITLE}
        description={PAGE_DESCRIPTION}
        actions={
          <Button variant="outline" asChild>
            <Link to={CALL_RECORDS_PAGE_PATH} search={callRecordsSearch()}>
              <History />
              {CALL_RECORDS}
            </Link>
          </Button>
        }
      />
      {broken.map((row) => (
        <BreakerBanner key={row.use} row={row} />
      ))}
      <section aria-label={A11Y.usesRegion} className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <SectionLabel>{TABLE.label}</SectionLabel>
            {data && (
              <span className="text-12 whitespace-nowrap text-muted-foreground">
                {TABLE.count(data.rows.length)}
              </span>
            )}
          </div>
          <div className="flex min-w-0 items-center gap-1">
            <Pencil aria-hidden className="size-3.25 shrink-0 text-subtle-foreground" />
            <span className="truncate text-12 text-subtle-foreground">{TABLE.note}</span>
          </div>
        </div>
        {conflicts && conflictInfo && (
          <EditConflictAlert
            conflict={conflictInfo}
            copy={{
              title: CONFLICT.title(conflicts.map(modelUseName)),
              description: CONFLICT.description,
            }}
            onReload={() => {
              replaceEdits(editsAfterReload(editsRef.current, conflicts));
              setConflicts(null);
            }}
            onOverwrite={() => setConfirmOverwrite(true)}
          />
        )}
        {settings.isError ? (
          <LoadError onRetry={() => void settings.refetch()} />
        ) : (
          <ModelsTable
            rows={data?.rows ?? null}
            edits={edits}
            now={data?.now ?? new Date(0).toISOString()}
            onEdit={(row) => setEditing(row.use)}
          />
        )}
      </section>
      <Notes />

      {data && editingRow && (
        <ModelDrawer
          key={editingRow.use}
          start={edits.get(editingRow.use) ?? editOf(editingRow)}
          settings={data}
          onConfirm={(edit: ModelUseEdit) => {
            replaceEdits(applyModelEdit(editsRef.current, editingRow, edit));
            setEditing(null);
          }}
          onClose={() => setEditing(null)}
        />
      )}

      <PauseConfirmDialog
        preview={pausePreview}
        pending={save.isPending}
        onCancel={() => {
          setPausePreview(null);
          finishLeaving(false);
        }}
        onConfirm={() => {
          setPausePreview(null);
          void submit();
        }}
      />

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
        description={LEAVE.page(dirtyCount)}
        onDiscard={() => {
          discard();
          if (blocker.status === 'blocked') blocker.proceed();
        }}
        onSaveAndLeave={() => {
          leaveAfterSave.current = true;
          void requestSave();
        }}
      />
    </SettingsLayout>
  );
}
