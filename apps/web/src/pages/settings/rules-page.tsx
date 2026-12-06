import type { RiskSignalSettings } from '@forcome/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useBlocker, useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { EditConflictAlert, OverwriteDialog } from '@/components/edit-conflict';
import { LoadError } from '@/components/load-error';
import { SaveBar } from '@/components/save-bar';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsCount, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { UnsavedChangesDialog } from '@/components/unsaved-changes-dialog';
import { api, ApiRequestError, NetworkError } from '@/lib/api';
import { formatClock } from '@/lib/channel';
import { useCurrentMember } from '@/lib/current-member';
import { dismissToast, showError, showNeutral, showSuccess, showWarning } from '@/lib/notify';
import { pages } from '@/lib/pages';
import { riskSignalSettingsQuery } from '@/lib/risk-signals';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { useWaiting } from '@/lib/use-waiting';
import {
  A11Y,
  CONFLICT,
  DIRTY_DOT,
  LEAVE,
  PAGE_DESCRIPTION,
  PAGE_TITLE,
  RULE_TABS,
  SAVE_BAR,
  SAVE_RESULT,
  tabPlaceholder,
  type RuleTab,
} from './p19-copy';
import { riskChangeLines, riskFormOf, riskUpdateOf, type RiskForm } from './risk-signal-edits';
import { RiskSignalsTab } from './risk-signals-tab';
import { rulesSearchSchema } from './rules-search';
import { SettingsHeader, SettingsLayout } from './settings-layout';

/*
 * P19 设置 · 处理规则（原型画板 SettingsRules、状态板 K15；PRD 4.1、P19）：页头 + 五个页签（发送方式与阈值 · 风险信号 · 渠道内容能力 ·
 * 处理说明 · 动作分级）+ 吸底保存栏（前三个页签共用，K6）。页签写在地址栏（?tab=，默认的「发送方式与阈值」不写），切页签不丢修改，
 * 有未保存修改的页签名旁一个警示色圆点（原型 rule_tabs 的 dirty_dot）。
 * 合并期待办 16 接上「风险信号」（K15，risk-signals-tab.tsx）；其余页签由各自的待办接上，接上前页签里只有一行「本页签由待办 NN 实现」。
 * 风险信号的保存：整份提交、带编辑时的 version；别人先保存过时 409，给 G7 横幅（查看最新 / 覆盖保存，覆盖先二次确认）；
 * 断网保留修改、恢复后自动重试一次（K6，同 P20、P25）；有未保存的修改时离开本页先确认（G8），地址栏参数（切页签）的变化不算离开。
 */

const SAVE_TOAST = 'rules-save';
const OFFLINE_TOAST = 'rules-save-offline';
const DEFAULT_TAB: RuleTab = 'send_mode';

/** 页面上的修改：表单与它所依据的配置版本（保存时带上，别人先保存过时 409） */
interface RiskEdit {
  readonly form: RiskForm;
  readonly baseVersion: number;
}

/** 等风险信号的配置时（超过 300ms）：区块头与一张 7 行的卡 */
function RiskSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-2.5">
      <Skeleton className="h-3.5 w-[34%]" />
      <div className="flex flex-col overflow-hidden rounded-xl border bg-card shadow-xs">
        {Array.from({ length: 7 }, (_, i) => (
          <div
            key={i}
            className="flex items-center gap-4 border-border-soft px-4 py-3 not-first:border-t"
          >
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-3 w-[22%]" />
              <Skeleton className="h-2.5 w-[48%]" />
            </div>
            <Skeleton className="h-4.5 w-8 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function RulesPage() {
  const navigate = useNavigate();
  const search = rulesSearchSchema.parse(useSearch({ strict: false }));
  const tab: RuleTab = search.tab ?? DEFAULT_TAB;
  const me = useCurrentMember();
  const queryClient = useQueryClient();
  const settings = useQuery(riskSignalSettingsQuery);
  const [attempt, setAttempt] = useState(0);
  const waiting = useWaiting(settings.isPending, `risk#${attempt}`);
  const [edit, setEdit] = useState<RiskEdit | null>(null);
  const [conflict, setConflict] = useState(false);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  /** 断网时等网络恢复后自动重试（K6） */
  const [waitingOnline, setWaitingOnline] = useState(false);
  // 断网时要立即失败（交给 K6 的断网处理），不能像 TanStack Query 默认的那样暂停到恢复联网
  const save = useMutation({ mutationFn: api.saveRiskSignalSettings, networkMode: 'always' });
  /** 重试提交的是重试那一刻页面上的修改（同 P20、P25） */
  const editRef = useRef(edit);
  useLayoutEffect(() => {
    editRef.current = edit;
  });

  const data = settings.data;
  const saved = data ? riskFormOf(data) : null;
  const form = edit?.form ?? saved;
  const lines = saved && edit ? riskChangeLines(saved, edit.form) : [];
  const dirtyCount = lines.length;
  const summary = dirtyCount > 0 ? [...lines, SAVE_BAR.tail].join(SAVE_BAR.separator) : '';

  // G8：有未保存的修改时离开本页先确认；地址栏参数（切页签）的变化不算离开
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

  function replaceEdit(next: RiskEdit | null) {
    editRef.current = next;
    setEdit(next);
  }

  function changeForm(next: RiskForm) {
    if (!data) return;
    replaceEdit({ form: next, baseVersion: editRef.current?.baseVersion ?? data.version });
  }

  function savedOk(latest: RiskSignalSettings, sent: RiskEdit, text: string, retried: boolean) {
    queryClient.setQueryData(riskSignalSettingsQuery.queryKey, latest);
    // 保存途中又改了的留着（依据新的版本），没改的清掉
    const current = editRef.current;
    replaceEdit(
      current && current !== sent ? { form: current.form, baseVersion: latest.version } : null,
    );
    setConflict(false);
    setWaitingOnline(false);
    dismissToast(SAVE_TOAST);
    dismissToast(OFFLINE_TOAST);
    const at = formatClock(latest.now);
    if (retried) {
      showNeutral({
        title: SAVE_RESULT.retriedTitle,
        description: SAVE_RESULT.retriedDescription(at, text),
      });
    } else {
      showSuccess({
        title: SAVE_RESULT.savedTitle,
        description: SAVE_RESULT.savedDescription(text, me.name, at),
      });
    }
    finishLeaving(true);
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
      // 取最新的配置（横幅「查看最新」用）；页面上的修改与它依据的旧版本都留着，再点保存仍会冲突，覆盖要走「覆盖保存」
      void queryClient
        .fetchQuery({ ...riskSignalSettingsQuery, staleTime: 0 })
        .finally(() => setConflict(true));
      return true;
    }
    return false;
  }

  function failed(error: unknown) {
    finishLeaving(false);
    dismissToast(OFFLINE_TOAST);
    showError({
      id: SAVE_TOAST,
      action: SAVE_RESULT.failedAction,
      error,
      description: SAVE_RESULT.failedDescription,
      retry: () => submit(),
    });
  }

  async function submit(retried = false) {
    const sent = editRef.current;
    const base = queryClient.getQueryData(riskSignalSettingsQuery.queryKey);
    if (!sent || !base) return;
    const text = riskChangeLines(riskFormOf(base), sent.form).join(SAVE_BAR.separator);
    try {
      const latest = await save.mutateAsync(riskUpdateOf(sent.form, sent.baseVersion));
      savedOk(latest, sent, text, retried);
    } catch (error) {
      if (handledOnPage(error)) finishLeaving(false);
      else failed(error);
    }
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
    replaceEdit(null);
    setConflict(false);
    setWaitingOnline(false);
    dismissToast(SAVE_TOAST);
    dismissToast(OFFLINE_TOAST);
  }

  /** 「覆盖保存」：页面上的修改改依据最新的版本再提交 */
  function overwrite() {
    setConfirmOverwrite(false);
    const latest = queryClient.getQueryData(riskSignalSettingsQuery.queryKey);
    const current = editRef.current;
    if (!latest || !current) return;
    replaceEdit({ form: current.form, baseVersion: latest.version });
    setConflict(false);
    void submit();
  }

  const conflictInfo = conflict ? { who: CONFLICT.who, at: null, fields: [] } : null;

  return (
    <SettingsLayout
      footer={
        <SaveBar
          copy={SAVE_BAR}
          label={A11Y.saveBar}
          dirtyCount={dirtyCount}
          summary={summary}
          saving={save.isPending || waitingOnline}
          onDiscard={discard}
          onSave={() => void submit()}
        />
      }
    >
      <SettingsHeader title={PAGE_TITLE} description={PAGE_DESCRIPTION} />
      <Tabs
        value={tab}
        onValueChange={(value) =>
          void navigate({
            to: pages.settingsRules.path,
            search: (prev) => ({
              ...prev,
              tab: value === DEFAULT_TAB ? undefined : (value as Exclude<RuleTab, 'send_mode'>),
            }),
            replace: true,
          })
        }
        className="flex flex-col gap-4"
      >
        <TabsList>
          {RULE_TABS.map(({ value, label }) => (
            <TabsTrigger key={value} value={value}>
              <span className="flex items-center gap-0.5">
                {label}
                {value === 'risk_signals' && dirtyCount > 0 && (
                  <span
                    role="img"
                    aria-label={DIRTY_DOT}
                    title={DIRTY_DOT}
                    className="size-1.5 rounded-full bg-warning"
                  />
                )}
              </span>
              {value === 'risk_signals' && data && <TabsCount>{data.signals.length}</TabsCount>}
            </TabsTrigger>
          ))}
        </TabsList>
        {RULE_TABS.map(({ value, issue }) =>
          value === 'risk_signals' ? (
            <TabsContent key={value} value={value} className="flex flex-col gap-2.5">
              {conflictInfo && (
                <EditConflictAlert
                  conflict={conflictInfo}
                  copy={CONFLICT}
                  onReload={() => {
                    replaceEdit(null);
                    setConflict(false);
                  }}
                  onOverwrite={() => setConfirmOverwrite(true)}
                />
              )}
              {data && form ? (
                <RiskSignalsTab settings={data} form={form} onChange={changeForm} />
              ) : settings.isError || waiting.failed ? (
                <LoadError
                  onRetry={() => {
                    setAttempt((n) => n + 1);
                    void settings.refetch();
                  }}
                />
              ) : waiting.slow ? (
                <RiskSkeleton />
              ) : null}
            </TabsContent>
          ) : (
            <TabsContent key={value} value={value}>
              <p
                className="text-13 text-muted-foreground"
                data-testid={`rules-tab-placeholder-${value}`}
              >
                {tabPlaceholder(issue)}
              </p>
            </TabsContent>
          ),
        )}
      </Tabs>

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
          void submit();
        }}
      />
    </SettingsLayout>
  );
}
