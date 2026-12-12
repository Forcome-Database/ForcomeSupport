import {
  platformLabels,
  mailProviderLabels,
  platformTerms,
  storeOverrideText,
  type MailProvider,
  type Store,
  type StoreConnection,
  type StoreOverride,
} from '@forcome/contracts';
import { Link } from '@tanstack/react-router';
import { Check, Copy, Plus, Store as StoreIcon } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { EmptyState } from '@/components/empty-state';
import { InfoTip } from '@/components/info-tip';
import { SectionLabel } from '@/components/section-label';
import { ChannelBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { pages } from '@/lib/pages';
import { ConnectionBadge } from './channel-cards';
import {
  A11Y,
  CONFIG_LAYERS,
  EMPTY_STORES,
  RULE_ROUTE,
  STORE_SECTION,
  STORE_TABLE,
} from './p18-copy';

/*
 * P18 店铺表（原型 build_settings.p18_stores()）：
 * 列为 店铺 · 站点（加粗为默认）· 进线邮箱（下一行写用途与服务商）· 平台标识（可复制）· 覆盖项（只读）· 状态 · 行尾「编辑」；
 * 表头上方「店铺 N 个 | ⓘ 进线识别 ⓘ 配置取值层级」，右侧「新增店铺」。上线初期没有店铺时显示空状态。
 * 覆盖项（R-ST-04 只读汇总，合并期待办 12）：「模板 N」跳模板页按这个店铺筛，「白名单 N」跳 P19「渠道内容能力」，「素材 N」跳 P16
 * 素材库按这个店铺筛（第 20 张），「处理说明 N」（覆盖的段数）跳 P19「处理说明」并选中这个店铺（第 43 张）；SLA（第 60 张）随它的
 * 待办加项；没有覆盖写「—」。
 */

/** 覆盖项的一项：点击跳到维护它的设置页（客服主管的页面；管理员没有权限时那页显示 G2） */
function OverrideLink({ store, override }: { store: Store; override: StoreOverride }) {
  const text = storeOverrideText(override);
  const className = 'text-13 font-medium whitespace-nowrap text-primary hover:underline';
  if (override.kind === 'template') {
    return (
      <Link to={pages.settingsTemplates.path} search={{ store: store.id }} className={className}>
        {text}
      </Link>
    );
  }
  if (override.kind === 'instructions') {
    return (
      <Link
        to={pages.settingsRules.path}
        search={{ tab: 'instructions', store: store.id }}
        className={className}
      >
        {text}
      </Link>
    );
  }
  if (override.kind === 'asset') {
    return (
      <Link
        to={pages.knowledge.path}
        search={{ tab: 'assets', store: store.id }}
        className={className}
      >
        {text}
      </Link>
    );
  }
  return (
    <Link to={pages.settingsRules.path} search={{ tab: 'channel_content' }} className={className}>
      {text}
    </Link>
  );
}

function OverridesCell({ store }: { store: Store }) {
  if (store.overrides.length === 0) {
    return <span className="text-13 text-subtle-foreground">{STORE_TABLE.noOverrides}</span>;
  }
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5" data-testid="store-overrides">
      {store.overrides.map((override) => (
        <OverrideLink key={override.kind} store={store} override={override} />
      ))}
    </div>
  );
}

function SiteCell({ store }: { store: Store }) {
  return (
    <div
      title={STORE_TABLE.defaultSiteTitle(store.defaultSite)}
      className="text-13 whitespace-nowrap text-subtle-foreground"
    >
      {store.sites.map((site, index) => (
        <Fragment key={site}>
          {index > 0 && STORE_TABLE.separator}
          <span
            className={
              site === store.defaultSite ? 'font-bold text-foreground' : 'text-muted-foreground'
            }
          >
            {site}
          </span>
        </Fragment>
      ))}
    </div>
  );
}

/** 平台标识全文显示，右侧复制（复制后图标短暂变成勾） */
function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <span className="truncate text-13 text-ink-2" title={value}>
        {value}
      </span>
      <button
        type="button"
        aria-label={copied ? A11Y.copied : A11Y.copy(value)}
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => setCopied(true));
        }}
        className="shrink-0 rounded-sm text-subtle-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {copied ? <Check className="size-3.25 text-success" /> : <Copy className="size-3.25" />}
      </button>
    </div>
  );
}

/**
 * 「状态」列（6.9、K20 小样）：各连接同一状态时写该状态并在下方列出连接（例「已连接 / Gmail · SP-API」）；
 * 不同时逐个写出不是已连接的那几个（例「SP-API 未连接」）。
 */
function StoreStatus({ store }: { store: Store }) {
  // 进线邮箱按服务商各一个连接（D-28：「163 企业邮箱 · SP-API」「163 企业邮箱 连接异常」），订单接口一个
  const names: Record<StoreConnection['kind'], string> = {
    ...mailProviderLabels,
    orders: platformTerms[store.platform].ordersApi,
  };
  const [first] = store.connections;
  if (first && store.connections.every((c) => c.status === first.status)) {
    return (
      <div className="flex flex-col items-start gap-0.75">
        <ConnectionBadge status={first.status} />
        <span className="text-11 whitespace-nowrap text-subtle-foreground">
          {store.connections.map((c) => names[c.kind]).join(STORE_TABLE.separator)}
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-0.75">
      {store.connections
        .filter((c) => c.status !== 'connected')
        .map((c) => (
          <ConnectionBadge key={c.kind} status={c.status} prefix={names[c.kind]} />
        ))}
    </div>
  );
}

/**
 * 「进线邮箱」列：每个地址一行，下一行写用途与服务商（D-28，例「亚马逊买家消息 · 163 企业邮箱」）。各邮箱同一个服务商时
 * 用途与服务商在所有地址之后写一次；服务商不同时每个地址下各写一行（原型的示例每个店铺只有一个邮箱）
 */
function MailboxCell({ store }: { store: Store }) {
  const usage = platformTerms[store.platform].mailbox;
  const mixed = new Set(store.mailboxes.map((m) => m.provider)).size > 1;
  const usageLine = (provider: MailProvider, key?: string) => (
    <span key={key} className="text-11 text-subtle-foreground">
      {STORE_TABLE.mailboxUsage(usage, mailProviderLabels[provider])}
    </span>
  );
  const [first] = store.mailboxes;
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      {store.mailboxes.map(({ address, provider }) => (
        <Fragment key={address}>
          <span className="truncate text-13 font-semibold text-foreground" title={address}>
            {address}
          </span>
          {mixed && usageLine(provider, `${address}-usage`)}
        </Fragment>
      ))}
      {!mixed && first && usageLine(first.provider)}
    </div>
  );
}

function StoreRow({ store, onEdit }: { store: Store; onEdit: (store: Store) => void }) {
  const terms = platformTerms[store.platform];
  return (
    <TableRow data-testid="store-row">
      <TableCell className="py-3">
        <div className="flex flex-col items-start gap-1">
          <span className="truncate text-13 font-semibold text-foreground">{store.name}</span>
          <ChannelBadge channel={store.platform}>{platformLabels[store.platform]}</ChannelBadge>
        </div>
      </TableCell>
      <TableCell className="py-3">
        <SiteCell store={store} />
      </TableCell>
      <TableCell className="py-3">
        <MailboxCell store={store} />
      </TableCell>
      <TableCell className="py-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-11 text-subtle-foreground">{terms.platformId}</span>
          <CopyValue value={store.platformId} />
        </div>
      </TableCell>
      <TableCell className="py-3">
        <OverridesCell store={store} />
      </TableCell>
      <TableCell className="py-3">
        <StoreStatus store={store} />
      </TableCell>
      <TableCell className="py-3 text-right">
        <Button
          variant="text-link"
          size="text"
          aria-label={A11Y.edit(store.name)}
          onClick={() => onEdit(store)}
        >
          {STORE_TABLE.edit}
        </Button>
      </TableCell>
    </TableRow>
  );
}

export function StoreTable({
  stores,
  onCreate,
  onEdit,
}: {
  stores: readonly Store[];
  onCreate: () => void;
  onEdit: (store: Store) => void;
}) {
  return (
    <section aria-label={A11Y.storesRegion} className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5">
          <SectionLabel>{STORE_SECTION.label}</SectionLabel>
          <span className="text-12 whitespace-nowrap text-muted-foreground">
            {STORE_SECTION.count(stores.length)}
          </span>
          <span aria-hidden className="h-3 w-px bg-border" />
          <InfoTip label={STORE_SECTION.ruleLabel} tip={RULE_ROUTE} />
          <InfoTip label={STORE_SECTION.layersLabel} tip={CONFIG_LAYERS} />
        </div>
        <Button variant="outline" size="sm" onClick={onCreate}>
          <Plus />
          {STORE_SECTION.create}
        </Button>
      </div>
      {stores.length === 0 ? (
        <Card>
          <EmptyState
            icon={StoreIcon}
            title={EMPTY_STORES.title}
            description={EMPTY_STORES.description}
            action={
              <Button variant="outline" onClick={onCreate}>
                <Plus />
                {STORE_SECTION.create}
              </Button>
            }
          />
        </Card>
      ) : (
        <Table>
          {/* 原型 grid 170 110 220 230 1fr 140 40，间距 12、左右边距 16 */}
          <colgroup>
            <col className="w-48" />
            <col className="w-30.5" />
            <col className="w-58" />
            <col className="w-60.5" />
            <col />
            <col className="w-38" />
            <col className="w-15.5" />
          </colgroup>
          <TableHeader>
            <TableRow>
              <TableHead>{STORE_TABLE.columns.store}</TableHead>
              <TableHead>{STORE_TABLE.columns.sites}</TableHead>
              <TableHead>{STORE_TABLE.columns.mailboxes}</TableHead>
              <TableHead>{STORE_TABLE.columns.platformId}</TableHead>
              <TableHead>{STORE_TABLE.columns.overrides}</TableHead>
              <TableHead>{STORE_TABLE.columns.status}</TableHead>
              <TableHead>
                <span className="sr-only">{A11Y.actionsColumn}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {stores.map((store) => (
              <StoreRow key={store.id} store={store} onEdit={onEdit} />
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
