import type { ChannelContentSettings } from '@forcome/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useBlocker, useNavigate, useSearch } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { LoadError } from '@/components/load-error';
import { SaveBar } from '@/components/save-bar';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { UnsavedChangesDialog } from '@/components/unsaved-changes-dialog';
import { api, ApiRequestError } from '@/lib/api';
import { formatClock, storeOptionsQuery } from '@/lib/channel';
import { useCurrentMember } from '@/lib/current-member';
import { pages } from '@/lib/pages';
import { dismissToast, showError, showSuccess } from '@/lib/notify';
import { endSessionIfUnauthenticated } from '@/lib/session';
import {
  NO_WHITELIST_EDITS,
  whitelistChangeLines,
  whitelistEditCount,
  whitelistErrorsOf,
  whitelistSaveOf,
  type WhitelistEdits,
} from './channel-content-edits';
import { ChannelContentTab } from './channel-content-tab';
import {
  A11Y,
  BOTTOM_SAVE_TABS,
  LEAVE,
  PAGE_DESCRIPTION,
  PAGE_TITLE,
  SAVE_BAR,
  SAVE_RESULT,
  TAB_ISSUES,
  TAB_PENDING,
  TABS,
} from './p19-copy';
import { allRulesTabs, rulesSearchSchema, type RulesTab } from './rules-search';
import { SettingsHeader, SettingsLayout } from './settings-layout';

/**
 * P19 设置 · 处理规则（原型画板 SettingsRules；PRD 4.1、P19）：页头（待办 05）+ 五个页签（发送方式与阈值 · 风险信号 · 渠道内容能力 ·
 * 处理说明 · 动作分级，合并期待办 12 出全；默认第一个，页签写进地址栏 ?tab=，默认的不写）。合并期待办 12 做「渠道内容能力」（K16，
 * channel-content-tab.tsx）；其余四个页签由第 47、16、43、51 张接上，接上之前页签内只写一行「本页签由待办 NN 实现」。
 * 前三个页签的修改由吸底保存栏统一保存（K6）：有修改的页签名旁一个警示色圆点；有未保存的修改时离开本页先确认（G8）。
 */

const SAVE_TOAST = 'rules-save';
const CHANNEL_CONTENT_QUERY_KEY = ['settings', 'channel-content'] as const;

export function RulesPage() {
  const search = rulesSearchSchema.parse(useSearch({ strict: false }));
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useCurrentMember();
  const tab: RulesTab = search.tab ?? 'send_mode';
  const channelContent = useQuery({
    queryKey: CHANNEL_CONTENT_QUERY_KEY,
    queryFn: api.channelContent,
  });
  const stores = useQuery(storeOptionsQuery).data ?? [];
  const storeNames = new Map(stores.map((store) => [store.id, store.name]));
  const [edits, setEdits] = useState<WhitelistEdits>(NO_WHITELIST_EDITS);
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const save = useMutation({ mutationFn: api.saveChannelContent, networkMode: 'always' });

  const dirtyCount = whitelistEditCount(edits);
  const summary = whitelistChangeLines(edits, storeNames).join(SAVE_BAR.separator);

  // G8：有未保存的修改时离开本页先确认；切页签（地址栏参数）不算离开
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => dirtyCount > 0 && current.pathname !== next.pathname,
    enableBeforeUnload: dirtyCount > 0,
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

  function changeEdits(next: WhitelistEdits) {
    setEdits(next);
    setErrors(new Map());
  }

  function saved(latest: ChannelContentSettings, savedLines: string) {
    queryClient.setQueryData(CHANNEL_CONTENT_QUERY_KEY, latest);
    // 店铺的「覆盖项」随白名单变
    void queryClient.invalidateQueries({ queryKey: ['channel'] });
    setEdits(NO_WHITELIST_EDITS);
    setErrors(new Map());
    dismissToast(SAVE_TOAST);
    showSuccess({
      title: SAVE_RESULT.savedTitle,
      description: SAVE_RESULT.savedDescription(
        savedLines,
        me.name,
        formatClock(new Date().toISOString()),
      ),
    });
    finishLeaving(true);
  }

  async function submit() {
    const sent = edits;
    if (whitelistEditCount(sent) === 0) return;
    const sentLines = whitelistChangeLines(sent, storeNames).join(SAVE_BAR.separator);
    try {
      saved(await save.mutateAsync(whitelistSaveOf(sent)), sentLines);
    } catch (error) {
      finishLeaving(false);
      if (endSessionIfUnauthenticated(queryClient, error)) return;
      if (error instanceof ApiRequestError && error.status === 400 && error.fields) {
        // 别人刚加了同一个域名等：在白名单下方写出，改到「渠道内容能力」页签
        setErrors(whitelistErrorsOf(sent, error.fields));
        void navigate({ to: pages.settingsRules.path, search: { tab: 'channel_content' } });
        void channelContent.refetch();
        return;
      }
      showError({
        id: SAVE_TOAST,
        action: SAVE_RESULT.failedAction,
        error,
        description: SAVE_RESULT.failedDescription,
        retry: () => submit(),
      });
    }
  }

  function discard() {
    setEdits(NO_WHITELIST_EDITS);
    setErrors(new Map());
  }

  const bottomSave = BOTTOM_SAVE_TABS.includes(tab);

  return (
    <SettingsLayout
      footer={
        bottomSave ? (
          <SaveBar
            copy={SAVE_BAR}
            label={A11Y.saveBar}
            dirtyCount={dirtyCount}
            summary={summary}
            saving={save.isPending}
            onDiscard={discard}
            onSave={() => void submit()}
          />
        ) : undefined
      }
    >
      <SettingsHeader title={PAGE_TITLE} description={PAGE_DESCRIPTION} />
      <Tabs
        value={tab}
        onValueChange={(value) => {
          const next = value as RulesTab;
          void navigate({
            to: pages.settingsRules.path,
            search: next === 'send_mode' ? {} : { tab: next },
          });
        }}
        className="flex flex-col gap-4"
      >
        <TabsList>
          {allRulesTabs.map((value) => (
            <TabsTrigger key={value} value={value} data-testid={`rules-tab-${value}`}>
              {TABS[value]}
              {value === 'channel_content' && dirtyCount > 0 && (
                <span aria-hidden className="size-1.5 rounded-full bg-warning" />
              )}
            </TabsTrigger>
          ))}
        </TabsList>
        {allRulesTabs.map((value) => {
          const issue = TAB_ISSUES[value];
          if (issue === undefined) return null;
          return (
            <TabsContent key={value} value={value}>
              <p className="text-13 text-muted-foreground" data-testid="rules-tab-pending">
                {TAB_PENDING(issue)}
              </p>
            </TabsContent>
          );
        })}
        <TabsContent value="channel_content">
          {channelContent.isError ? (
            <LoadError onRetry={() => void channelContent.refetch()} />
          ) : (
            <ChannelContentTab
              saved={channelContent.data?.whitelist ?? null}
              edits={edits}
              errors={errors}
              stores={stores}
              onChange={changeEdits}
            />
          )}
        </TabsContent>
      </Tabs>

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
