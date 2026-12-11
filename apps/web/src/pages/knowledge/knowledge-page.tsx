import { knowledgeAccessOf, type KnowledgeTab, type LibraryAsset } from '@forcome/contracts';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { PageHead } from '@/components/page-head';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsCount, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useCurrentMember } from '@/lib/current-member';
import { knowledgeOverviewQuery } from '@/lib/knowledge';
import { pages } from '@/lib/pages';
import { AssetDrawer, type AssetDrawerTarget } from './asset-drawer';
import { AssetsTab, AssetsToolbar } from './assets-tab';
import { EntriesTab } from './entries-tab';
import { EntryDrawer, EntryFullDrawer, type EntryDrawerTarget } from './entry-drawer';
import { GapsTab, useGapDraft } from './gaps-tab';
import { knowledgeSearchSchema, tabOf, type KnowledgeSearch } from './knowledge-search';
import { createButtonLabel, PAGE_DESCRIPTION, PAGE_TITLE, TABS } from './p16-copy';
import { ReviewTab } from './review-tab';

/*
 * P16 知识库（原型画板 KnowledgeBase；PRD P16；合并期待办 20 换掉开发占位页）：页头（标题、说明、新建条目），页签「条目 · 素材库 ·
 * 待审核 · 知识缺口」（待审核与知识缺口带数），各页签的内容在同名文件里。
 * - 页签与按钮按角色（PRD 10.1、K29 ③，contracts knowledgeAccessOf）：坐席只有条目与素材库、只读；售后负责人只能新建排查树
 *   （按钮写「新建排查树」）；客服主管能改政策规则、没有新建；知识库负责人全部。地址里的页签自己没有时回到「条目」；
 * - 地址栏条件见 knowledge-search.ts（通知落点：过期 → ?entry=…，待审核汇总 → ?tab=review，缺口周汇总 → ?tab=gaps）；
 * - 素材库页签的搜索与「上传素材」在页签行右侧（K11），新建条目按钮在页头（P16）；在素材库页签时页头不出「新建条目」，
 *   避免同屏两个主按钮。
 */

const tabValue = (tab: KnowledgeTab): string => tab;

export function KnowledgePage() {
  const member = useCurrentMember();
  const navigate = useNavigate();
  const search = knowledgeSearchSchema.parse(useSearch({ strict: false }));
  const access = knowledgeAccessOf(member.roles);
  const requested = tabOf(search);
  const active: KnowledgeTab = access.tabs.includes(requested) ? requested : 'entries';
  const overview = useQuery(knowledgeOverviewQuery);
  const draft = useGapDraft();
  const [entryDrawer, setEntryDrawer] = useState<EntryDrawerTarget | null>(null);
  const [fullEntry, setFullEntry] = useState<string | null>(null);
  const [assetDrawer, setAssetDrawer] = useState<AssetDrawerTarget | null>(null);
  const [assetQuery, setAssetQuery] = useState('');

  const go = (next: KnowledgeSearch) =>
    void navigate({ to: pages.knowledge.path, search: next, replace: true });

  const count = (tab: KnowledgeTab): number | null => {
    if (!overview.data) return null;
    if (tab === 'review') return overview.data.reviews;
    if (tab === 'gaps') return overview.data.gaps;
    return null;
  };

  return (
    <Tabs
      value={tabValue(active)}
      onValueChange={(value) => {
        const tab = access.tabs.find((t) => t === value);
        if (tab) go(tab === 'entries' ? {} : { tab });
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <PageHead
        title={PAGE_TITLE}
        description={PAGE_DESCRIPTION}
        actions={
          access.create.length > 0 && active !== 'assets' ? (
            <Button onClick={() => setEntryDrawer({ mode: 'create' })}>
              <Plus />
              {createButtonLabel(access.create)}
            </Button>
          ) : undefined
        }
        tabs={
          <div className="flex items-center justify-between gap-4 border-b">
            <TabsList className="border-b-0">
              {access.tabs.map((tab) => {
                const n = count(tab);
                return (
                  <TabsTrigger key={tab} value={tabValue(tab)}>
                    {TABS[tab]}
                    {n !== null && <TabsCount>{n}</TabsCount>}
                  </TabsTrigger>
                );
              })}
            </TabsList>
            {active === 'assets' && (
              <div className="pb-1.5">
                <AssetsToolbar
                  query={assetQuery}
                  canUpload={access.assets}
                  onQuery={setAssetQuery}
                  onUpload={() => setAssetDrawer({ mode: 'create' })}
                />
              </div>
            )}
          </div>
        }
      />
      <div className="flex min-h-0 flex-1 px-6 py-3.5">
        <TabsContent value="entries" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {active === 'entries' && (
            <EntriesTab
              search={search}
              go={go}
              access={access}
              overview={overview.data}
              canDraft={access.gaps}
              drafting={draft.drafting}
              onDraft={(cluster) => void draft.start(cluster)}
              onEdit={(id) => setEntryDrawer({ mode: 'edit', id })}
              onFull={setFullEntry}
            />
          )}
        </TabsContent>
        <TabsContent value="assets" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {active === 'assets' && (
            <AssetsTab
              query={assetQuery}
              storeId={search.store}
              overview={overview.data}
              editable={access.assets}
              onEdit={(asset: LibraryAsset) => setAssetDrawer({ mode: 'edit', asset })}
              onClearStore={() => go({ tab: 'assets' })}
            />
          )}
        </TabsContent>
        {access.tabs.includes('review') && (
          <TabsContent value="review" className="flex min-h-0 min-w-0 flex-1 flex-col">
            {active === 'review' && (
              <ReviewTab search={search} go={go} access={access} overview={overview.data} />
            )}
          </TabsContent>
        )}
        {access.tabs.includes('gaps') && (
          <TabsContent value="gaps" className="flex min-h-0 min-w-0 flex-1 flex-col">
            {active === 'gaps' && (
              <GapsTab
                overview={overview.data}
                canHandle={access.gaps}
                memberId={member.id}
                draft={draft}
              />
            )}
          </TabsContent>
        )}
      </div>
      <EntryDrawer
        target={entryDrawer}
        overview={overview.data}
        access={access}
        memberId={member.id}
        onClose={() => setEntryDrawer(null)}
      />
      <EntryFullDrawer
        entryId={fullEntry}
        overview={overview.data}
        access={access}
        onEdit={(id) => setEntryDrawer({ mode: 'edit', id })}
        onClose={() => setFullEntry(null)}
      />
      <AssetDrawer
        target={assetDrawer}
        overview={overview.data}
        onClose={() => setAssetDrawer(null)}
      />
    </Tabs>
  );
}
