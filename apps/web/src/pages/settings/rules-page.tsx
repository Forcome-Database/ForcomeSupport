import type { ChannelContentSettings, RiskSignalSettings } from '@forcome/contracts';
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
import { formatClock, storeOptionsQuery } from '@/lib/channel';
import { useCurrentMember } from '@/lib/current-member';
import { dismissToast, showError, showNeutral, showSuccess, showWarning } from '@/lib/notify';
import { pages } from '@/lib/pages';
import { riskSignalSettingsQuery } from '@/lib/risk-signals';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { useWaiting } from '@/lib/use-waiting';
import {
  NO_WHITELIST_EDITS,
  whitelistChangeLines,
  whitelistEditCount,
  whitelistEditsLeft,
  whitelistErrorsOf,
  whitelistSaveOf,
  type WhitelistEdits,
} from './channel-content-edits';
import { ChannelContentTab } from './channel-content-tab';
import { InstructionsTab } from './instructions-tab';
import {
  A11Y,
  BOTTOM_SAVE_TABS,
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
 * P19 设置 · 处理规则（原型画板 SettingsRules、状态板 K15、K16；PRD 4.1、P19）：页头 + 五个页签（发送方式与阈值 · 风险信号 ·
 * 渠道内容能力 · 处理说明 · 动作分级）+ 吸底保存栏（前三个页签共用，K6；处理说明另行发布、动作分级即时生效，这两个页签不带保存栏）。
 * 页签写在地址栏（?tab=，默认的「发送方式与阈值」不写），切页签不丢修改，有未保存修改的页签名旁一个警示色圆点（原型 rule_tabs 的 dirty_dot）。
 * 合并期待办 16 接上「风险信号」（K15，risk-signals-tab.tsx），合并期待办 12 接上「渠道内容能力」（K16，channel-content-tab.tsx），
 * 合并期待办 43 接上「处理说明」（K21，instructions-tab.tsx：另行发布，不进保存栏）；
 * 其余页签由各自的待办接上，接上前页签里只有一行「本页签由待办 NN 实现」。
 * 保存栏把两个页签的修改一起保存：先存风险信号（整份提交、带编辑时的 version；别人先保存过时 409，给 G7 横幅：查看最新 / 覆盖保存，
 * 覆盖先二次确认），再存链接白名单（按增删提交；别人刚加了同一个域名等 400 时在白名单下方写出，并切到「渠道内容能力」页签）。
 * 断网保留修改、恢复后自动重试一次（K6，同 P20、P25）；有未保存的修改时离开本页先确认（G8），地址栏参数（切页签）的变化不算离开。
 */

const SAVE_TOAST = 'rules-save';
const OFFLINE_TOAST = 'rules-save-offline';
const DEFAULT_TAB: RuleTab = 'send_mode';
const CHANNEL_CONTENT_QUERY_KEY = ['settings', 'channel-content'] as const;

/** 页面上的修改：表单与它所依据的配置版本（保存时带上，别人先保存过时 409） */
interface RiskEdit {
  readonly form: RiskForm;
  readonly baseVersion: number;
}

/** 保存的哪一步出的错（两步的报错各回各的页签） */
type SaveStep = 'risk' | 'whitelist';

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

/** 页签名旁的圆点（该页签有未保存修改） */
function DirtyDot() {
  return (
    <span
      role="img"
      aria-label={DIRTY_DOT}
      title={DIRTY_DOT}
      className="size-1.5 rounded-full bg-warning"
    />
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
  const channelContent = useQuery({
    queryKey: CHANNEL_CONTENT_QUERY_KEY,
    queryFn: api.channelContent,
  });
  const stores = useQuery(storeOptionsQuery).data ?? [];
  const storeNames = new Map(stores.map((store) => [store.id, store.name]));
  const [riskEdit, setRiskEdit] = useState<RiskEdit | null>(null);
  const [whitelistEdits, setWhitelistEdits] = useState<WhitelistEdits>(NO_WHITELIST_EDITS);
  /** 白名单保存被拒时按域名的报错 */
  const [whitelistErrors, setWhitelistErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const [conflict, setConflict] = useState(false);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  /** 断网时等网络恢复后自动重试（K6） */
  const [waitingOnline, setWaitingOnline] = useState(false);
  // 断网时要立即失败（交给 K6 的断网处理），不能像 TanStack Query 默认的那样暂停到恢复联网
  const saveRisk = useMutation({ mutationFn: api.saveRiskSignalSettings, networkMode: 'always' });
  const saveWhitelist = useMutation({ mutationFn: api.saveChannelContent, networkMode: 'always' });
  /** 重试提交的是重试那一刻页面上的修改（同 P20、P25） */
  const riskRef = useRef(riskEdit);
  const whitelistRef = useRef(whitelistEdits);
  useLayoutEffect(() => {
    riskRef.current = riskEdit;
    whitelistRef.current = whitelistEdits;
  });

  const data = settings.data;
  const saved = data ? riskFormOf(data) : null;
  const form = riskEdit?.form ?? saved;
  const riskLines = saved && riskEdit ? riskChangeLines(saved, riskEdit.form) : [];
  const whitelistLines = whitelistChangeLines(whitelistEdits, storeNames);
  const riskDirty = riskLines.length;
  const whitelistDirty = whitelistEditCount(whitelistEdits);
  const dirtyCount = riskDirty + whitelistDirty;
  const summary =
    dirtyCount > 0 ? [...riskLines, ...whitelistLines, SAVE_BAR.tail].join(SAVE_BAR.separator) : '';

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

  function replaceRisk(next: RiskEdit | null) {
    riskRef.current = next;
    setRiskEdit(next);
  }

  function replaceWhitelist(next: WhitelistEdits) {
    whitelistRef.current = next;
    setWhitelistEdits(next);
  }

  function changeForm(next: RiskForm) {
    if (!data) return;
    replaceRisk({ form: next, baseVersion: riskRef.current?.baseVersion ?? data.version });
  }

  function changeWhitelist(next: WhitelistEdits) {
    replaceWhitelist(next);
    setWhitelistErrors(new Map());
  }

  function riskSaved(latest: RiskSignalSettings, sent: RiskEdit) {
    queryClient.setQueryData(riskSignalSettingsQuery.queryKey, latest);
    // 保存途中又改了的留着（依据新的版本），没改的清掉
    const current = riskRef.current;
    replaceRisk(
      current && current !== sent ? { form: current.form, baseVersion: latest.version } : null,
    );
    setConflict(false);
  }

  function whitelistSaved(latest: ChannelContentSettings, sent: WhitelistEdits) {
    queryClient.setQueryData(CHANNEL_CONTENT_QUERY_KEY, latest);
    // 店铺的「覆盖项」随白名单变
    void queryClient.invalidateQueries({ queryKey: ['channel'] });
    replaceWhitelist(whitelistEditsLeft(whitelistRef.current, sent));
    setWhitelistErrors(new Map());
  }

  /** 保存成功的浮层（只列这次存上的修改） */
  function announceSaved(lines: readonly string[], now: string | null, retried: boolean) {
    dismissToast(SAVE_TOAST);
    dismissToast(OFFLINE_TOAST);
    const text = lines.join(SAVE_BAR.separator);
    const at = formatClock(now ?? new Date().toISOString());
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
  }

  /** 会话结束、冲突、断网、白名单的字段报错在页面上处理，返回 true；其余交给失败浮层 */
  function handledOnPage(error: unknown, step: SaveStep, whitelist: WhitelistEdits): boolean {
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
    if (step === 'risk' && error instanceof ApiRequestError && error.status === 409) {
      // 取最新的配置（横幅「查看最新」用）；页面上的修改与它依据的旧版本都留着，再点保存仍会冲突，覆盖要走「覆盖保存」
      void queryClient
        .fetchQuery({ ...riskSignalSettingsQuery, staleTime: 0 })
        .finally(() => setConflict(true));
      return true;
    }
    if (
      step === 'whitelist' &&
      error instanceof ApiRequestError &&
      error.status === 400 &&
      error.fields
    ) {
      // 别人刚加了同一个域名等：在白名单下方写出，改到「渠道内容能力」页签
      setWhitelistErrors(whitelistErrorsOf(whitelist, error.fields));
      void navigate({
        to: pages.settingsRules.path,
        search: (prev) => ({ ...prev, tab: 'channel_content' }),
        replace: true,
      });
      void channelContent.refetch();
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
    const risk = riskRef.current;
    const whitelist = whitelistRef.current;
    const base = queryClient.getQueryData(riskSignalSettingsQuery.queryKey);
    const riskText = risk && base ? riskChangeLines(riskFormOf(base), risk.form) : [];
    const whitelistText = whitelistChangeLines(whitelist, storeNames);
    if (riskText.length === 0 && whitelistText.length === 0) return;
    const done: string[] = [];
    let now: string | null = null;
    let step: SaveStep = 'risk';
    try {
      if (risk && riskText.length > 0) {
        const latest = await saveRisk.mutateAsync(riskUpdateOf(risk.form, risk.baseVersion));
        riskSaved(latest, risk);
        done.push(...riskText);
        now = latest.now;
      }
      if (whitelistText.length > 0) {
        step = 'whitelist';
        whitelistSaved(await saveWhitelist.mutateAsync(whitelistSaveOf(whitelist)), whitelist);
        done.push(...whitelistText);
      }
    } catch (error) {
      // 先存上的一步照常报「已保存」，没存上的留在页面上
      if (done.length > 0) announceSaved(done, now, retried);
      if (handledOnPage(error, step, whitelist)) finishLeaving(false);
      else failed(error);
      return;
    }
    setWaitingOnline(false);
    announceSaved(done, now, retried);
    finishLeaving(true);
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
    replaceRisk(null);
    replaceWhitelist(NO_WHITELIST_EDITS);
    setWhitelistErrors(new Map());
    setConflict(false);
    setWaitingOnline(false);
    dismissToast(SAVE_TOAST);
    dismissToast(OFFLINE_TOAST);
  }

  /** 「覆盖保存」：页面上的修改改依据最新的版本再提交 */
  function overwrite() {
    setConfirmOverwrite(false);
    const latest = queryClient.getQueryData(riskSignalSettingsQuery.queryKey);
    const current = riskRef.current;
    if (!latest || !current) return;
    replaceRisk({ form: current.form, baseVersion: latest.version });
    setConflict(false);
    void submit();
  }

  const conflictInfo = conflict ? { who: CONFLICT.who, at: null, fields: [] } : null;

  return (
    <SettingsLayout
      footer={
        BOTTOM_SAVE_TABS.includes(tab) ? (
          <SaveBar
            copy={SAVE_BAR}
            label={A11Y.saveBar}
            dirtyCount={dirtyCount}
            summary={summary}
            saving={saveRisk.isPending || saveWhitelist.isPending || waitingOnline}
            onDiscard={discard}
            onSave={() => void submit()}
          />
        ) : undefined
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
                {value === 'risk_signals' && riskDirty > 0 && <DirtyDot />}
                {value === 'channel_content' && whitelistDirty > 0 && <DirtyDot />}
              </span>
              {value === 'risk_signals' && data && <TabsCount>{data.signals.length}</TabsCount>}
            </TabsTrigger>
          ))}
        </TabsList>
        {RULE_TABS.map(({ value, issue }) => {
          if (value === 'risk_signals') {
            return (
              <TabsContent key={value} value={value} className="flex flex-col gap-2.5">
                {conflictInfo && (
                  <EditConflictAlert
                    conflict={conflictInfo}
                    copy={CONFLICT}
                    onReload={() => {
                      replaceRisk(null);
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
            );
          }
          if (value === 'instructions') {
            return (
              <TabsContent key={value} value={value}>
                <InstructionsTab intent={search.intent} store={search.store} />
              </TabsContent>
            );
          }
          if (value === 'channel_content') {
            return (
              <TabsContent key={value} value={value}>
                {channelContent.isError ? (
                  <LoadError onRetry={() => void channelContent.refetch()} />
                ) : (
                  <ChannelContentTab
                    saved={channelContent.data?.whitelist ?? null}
                    edits={whitelistEdits}
                    errors={whitelistErrors}
                    stores={stores}
                    onChange={changeWhitelist}
                  />
                )}
              </TabsContent>
            );
          }
          return (
            <TabsContent key={value} value={value}>
              <p
                className="text-13 text-muted-foreground"
                data-testid={`rules-tab-placeholder-${value}`}
              >
                {tabPlaceholder(issue)}
              </p>
            </TabsContent>
          );
        })}
      </Tabs>

      <OverwriteDialog
        conflict={conflictInfo}
        open={confirmOverwrite}
        onOpenChange={setConfirmOverwrite}
        pending={saveRisk.isPending}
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
