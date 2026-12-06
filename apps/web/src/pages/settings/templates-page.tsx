import {
  replyLanguageChineseNames,
  scopePlatformLabel,
  scopeStoresLabel,
  templatePurposeLabels,
  type Template,
} from '@forcome/contracts';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { FileText, Info, Plus } from 'lucide-react';
import { useState } from 'react';
import { z } from 'zod';
import { EmptyState } from '@/components/empty-state';
import { ChoiceChip } from '@/components/filter-chip';
import { LoadError } from '@/components/load-error';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import { formatMonthDay, storeOptionsQuery } from '@/lib/channel';
import { pages } from '@/lib/pages';
import {
  A11Y,
  CREATE,
  EMPTY,
  FOOTNOTE,
  PAGE_DESCRIPTION,
  PAGE_TITLE,
  STORE_FILTER,
  TABLE,
} from './k24-copy';
import { SettingsHeader, SettingsLayout } from './settings-layout';
import { TemplateDrawer, TEMPLATES_QUERY_KEY, type TemplateDrawerTarget } from './template-drawer';
import { templatesForStore } from './template-form';

/*
 * 设置 · 模板（K24；原型 StatesAdmin K24，PRD「设置 · SLA、标签库、模板」；合并期待办 12）：页头「模板」与说明，右上「新建模板」；
 * 表格 模板 · 用途 · 语言 · 渠道 · 适用店铺 · 更新 · 行尾「编辑」（右侧抽屉，template-drawer.tsx）；表下一行带 ⓘ 的注。
 * P18「覆盖项」的「模板 N」点进来带 ?store=（协调者 2026-12-06 定）：表格上方出一枚「适用店铺：店铺名」筛选芯片，只列适用店铺里
 * 有这个店铺的模板，选「全部」清除。原型没画这枚芯片，登记 docs/agents/prototype.md。
 */

export const templatesSearchSchema = z.object({
  store: z.uuid().optional().catch(undefined),
});

function TemplateRow({
  template,
  storeNames,
  onEdit,
}: {
  template: Template;
  storeNames: ReadonlyMap<string, string>;
  onEdit: (template: Template) => void;
}) {
  const stores = scopeStoresLabel(template.scope.storeIds, storeNames);
  return (
    <TableRow data-testid="template-row">
      <TableCell className="py-3">
        <span
          className="block truncate text-13 font-semibold text-foreground"
          title={template.name}
        >
          {template.name}
        </span>
      </TableCell>
      <TableCell className="py-3">
        <Badge tone="neutral">{templatePurposeLabels[template.purpose]}</Badge>
      </TableCell>
      <TableCell className="py-3 text-13">{replyLanguageChineseNames[template.language]}</TableCell>
      <TableCell className="py-3 text-13">{scopePlatformLabel(template.scope.platform)}</TableCell>
      <TableCell className="py-3 text-13">
        <span className="block truncate" title={stores}>
          {stores}
        </span>
      </TableCell>
      <TableCell className="py-3 text-13 text-muted-foreground tabular-nums">
        {formatMonthDay(template.updatedAt)}
      </TableCell>
      <TableCell className="py-3 text-right">
        <Button variant="text-link" size="text" onClick={() => onEdit(template)}>
          {TABLE.edit}
        </Button>
      </TableCell>
    </TableRow>
  );
}

export function TemplatesPage() {
  const search = templatesSearchSchema.parse(useSearch({ strict: false }));
  const navigate = useNavigate();
  const templates = useQuery({ queryKey: TEMPLATES_QUERY_KEY, queryFn: api.templates });
  const storeOptions = useQuery(storeOptionsQuery);
  const [target, setTarget] = useState<TemplateDrawerTarget | null>(null);
  const stores = storeOptions.data ?? [];
  const storeNames = new Map(stores.map((store) => [store.id, store.name]));
  const filterStore = search.store;
  const shown = templatesForStore(templates.data ?? [], filterStore);

  return (
    <SettingsLayout>
      <SettingsHeader
        title={PAGE_TITLE}
        description={PAGE_DESCRIPTION}
        actions={
          <Button onClick={() => setTarget({ mode: 'create' })}>
            <Plus />
            {CREATE}
          </Button>
        }
      />
      {filterStore && (
        <div className="flex items-center gap-2">
          <ChoiceChip
            label={STORE_FILTER}
            options={stores.map((store) => ({ value: store.id, label: store.name }))}
            selected={filterStore}
            onSelect={(store) =>
              void navigate({ to: pages.settingsTemplates.path, search: store ? { store } : {} })
            }
          />
        </div>
      )}
      {templates.isError ? (
        <LoadError onRetry={() => void templates.refetch()} />
      ) : templates.isPending ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : shown.length === 0 ? (
        <Card>
          <EmptyState
            icon={FileText}
            title={EMPTY.title}
            description={filterStore ? EMPTY.filtered : EMPTY.description}
          />
        </Card>
      ) : (
        <Table>
          <colgroup>
            <col />
            <col className="w-28" />
            <col className="w-25.5" />
            <col className="w-21" />
            <col className="w-63" />
            <col className="w-21" />
            <col className="w-15.5" />
          </colgroup>
          <TableHeader>
            <TableRow>
              <TableHead>{TABLE.columns.name}</TableHead>
              <TableHead>{TABLE.columns.purpose}</TableHead>
              <TableHead>{TABLE.columns.language}</TableHead>
              <TableHead>{TABLE.columns.platform}</TableHead>
              <TableHead>{TABLE.columns.stores}</TableHead>
              <TableHead>{TABLE.columns.updated}</TableHead>
              <TableHead>
                <span className="sr-only">{A11Y.actionsColumn}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((template) => (
              <TemplateRow
                key={template.id}
                template={template}
                storeNames={storeNames}
                onEdit={(t) => setTarget({ mode: 'edit', template: t })}
              />
            ))}
          </TableBody>
        </Table>
      )}
      <p className="flex items-start gap-1.5 text-12 leading-normal text-muted-foreground">
        <Info className="mt-0.5 size-3.25 shrink-0" />
        {FOOTNOTE}
      </p>
      <TemplateDrawer target={target} stores={stores} onClose={() => setTarget(null)} />
    </SettingsLayout>
  );
}
