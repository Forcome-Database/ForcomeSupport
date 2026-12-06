import {
  NOTIFICATION_OPEN_PATH,
  notificationOpenSearchSchema,
  type CurrentMember,
} from '@forcome/contracts';
import { useSuspenseQuery, type QueryClient } from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  redirect,
} from '@tanstack/react-router';
import { useEffect, useState, type ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';
import { Forbidden } from '@/components/forbidden';
import { Toaster, UndoToaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { LoadError } from '@/components/load-error';
import { CurrentMemberContext, useCurrentMember } from '@/lib/current-member';
import { deferredSubmits } from '@/lib/deferred-submit';
import { isInDingtalk } from '@/lib/dingtalk-inapp';
import {
  rememberPendingOpen,
  requestNotificationPanel,
  takePendingOpen,
} from '@/lib/notification-open';
import { notificationOpenTarget } from '@/lib/notifications';
import {
  canOpenPage,
  pages,
  sectionPaths,
  ticketDetailPath,
  type PageDefinition,
} from '@/lib/pages';
import {
  applyDensity,
  currentMemberQuery,
  devMembersQuery,
  LOGOUT_PATH,
  signedOutTarget,
  takeSessionExpired,
} from '@/lib/session';
import { LedgerPage } from '@/pages/aftersales/ledger-page';
import { ledgerSearchSchema } from '@/pages/aftersales/ledger-search';
import { AuditPage } from '@/pages/audit/audit-page';
import { auditSearchSchema } from '@/pages/audit/audit-search';
import { approvalsSearchSchema } from '@/pages/approvals/approvals-search';
import { DevLoginPage } from '@/pages/dev-login';
import { ApprovalsPage } from '@/pages/approvals/approvals-page';
import { DevPlaceholderPage } from '@/pages/dev-placeholder';
import { InboxPage } from '@/pages/inbox/inbox-page';
import { knowledgeSearchSchema } from '@/pages/knowledge/knowledge-search';
import { inboxSearchSchema } from '@/pages/inbox/inbox-search';
import { LogoutPage } from '@/pages/logout';
import { LoginCallbackPage } from '@/pages/login/login-callback';
import { LoginPage, loginSearchSchema } from '@/pages/login/login-page';
import { ReportsPage } from '@/pages/reports/reports-page';
import { reportsSearchSchema } from '@/pages/reports/reports-search';
import { firstSettingsPage } from '@/lib/settings-menu';
import { ActionsPage } from '@/pages/settings/actions-page';
import { ChannelsPage, channelsSearchSchema } from '@/pages/settings/channels-page';
import { HealthPage, healthSearchOf } from '@/pages/settings/health-page';
import { ModelsPage } from '@/pages/settings/models-page';
import { RulesPage } from '@/pages/settings/rules-page';
import { TemplatesPage, templatesSearchSchema } from '@/pages/settings/templates-page';
import { rulesSearchSchema } from '@/pages/settings/rules-search';
import { TeamPage, teamSearchSchema } from '@/pages/settings/team-page';
import { TicketDetailPage } from '@/pages/tickets/ticket-detail-page';
import { TicketsPage } from '@/pages/tickets/tickets-page';
import { ticketsSearchSchema } from '@/pages/tickets/tickets-search';

/*
 * 路由（ADR 0007：TanStack Router，代码定义）。登录后的页面都挂在 app 布局下：
 * 没登录（含会话 7 天无操作过期）时，开启了开发登录（非生产环境）就去开发登录页，否则去钉钉扫码登录页（G11，/login；
 * 过期的先显示 G12「已退出登录」）；扫码确认后钉钉把浏览器带到 /login/dingtalk 换会话（待办 05）。在钉钉里打开的去 /login
 * 免登（开了开发登录也一样，合并期待办 05）。
 * 「/」按角色进入默认首页（PRD 4.1）；各页面按能力把关，没有权限时在原地址显示 G2。
 * 钉钉工作通知卡片的「打开」落到 /open（G10 ⑩，待办 05）：解析出对象后跳过去；没登录时先记下，登录后进「/」时回到它。
 * 已有 P04、P05、P13、P17、P18、P20、P27（第一期做的）；收件箱、审批、知识库三个入口先落到开发占位页（合并期待办 01），
 * 分别由待办 06、23、20 换成 P01、P15、P16。
 */

interface RouterContext {
  queryClient: QueryClient;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  // 浮层提示（G5）的容器与悬停说明的 Provider 挂在根上，登录页与外壳里的页面都能用
  component: () => (
    <TooltipProvider>
      <Outlet />
      <Toaster />
      <UndoToaster />
    </TooltipProvider>
  ),
  errorComponent: ({ reset }) => (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <LoadError onRetry={reset} />
    </div>
  ),
});

const devLoginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dev-login',
  beforeLoad: async ({ context }) => {
    const members = await context.queryClient.ensureQueryData(devMembersQuery);
    if (!members) throw redirect({ to: '/' });
  },
  component: DevLoginPage,
});

/** 钉钉扫码登录（G11）与会话过期（G12「已退出登录」）；已登录时回到默认首页 */
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: loginSearchSchema,
  beforeLoad: async ({ context }) => {
    if (await context.queryClient.ensureQueryData(currentMemberQuery)) throw redirect({ to: '/' });
  },
  component: function LoginRouteComponent() {
    const { expired } = loginRoute.useSearch();
    return <LoginPage expired={expired === true} />;
  },
});

/** 扫码确认后钉钉带回的地址（钉钉开放平台「重定向 URL」）：用授权码换会话 */
const loginCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login/dingtalk',
  component: LoginCallbackPage,
});

/** 退出登录（头像菜单）：先导航到这里（离开原页面先过 G8），到了才结束会话；不在 app 布局下，原页面随之卸载 */
const logoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: LOGOUT_PATH,
  component: LogoutPage,
});

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: async ({ context }) => {
    const member = await context.queryClient.ensureQueryData(currentMemberQuery);
    if (!member) {
      const devLogin = Boolean(await context.queryClient.ensureQueryData(devMembersQuery));
      throw redirect(signedOutTarget(devLogin, takeSessionExpired(), isInDingtalk()));
    }
    // 先落密度再渲染外壳，刷新时不会先闪一下舒适档
    applyDensity(member?.density ?? null);
    return { member };
  },
  component: AppLayout,
});

function AppLayout() {
  // 读缓存而不是路由上下文：切换密度后缓存里的成员会先变（useSaveDensity），会话结束时会被置空（createQueryClient）
  const { data: member } = useSuspenseQuery(currentMemberQuery);
  if (!member) return <SignedOut />;
  return (
    <CurrentMemberContext value={member}>
      <SignedIn member={member} />
    </CurrentMemberContext>
  );
}

/** 会话在使用中结束（过期、被停用、退出）：回到登录入口（开发登录页，或钉钉扫码登录页；7 天未操作过期的先显示「已退出登录」） */
function SignedOut() {
  const { data: devMembers } = useSuspenseQuery(devMembersQuery);
  const [target] = useState(() =>
    signedOutTarget(Boolean(devMembers), takeSessionExpired(), isInDingtalk()),
  );
  useEffect(() => applyDensity(null), []);
  return <Navigate {...target} />;
}

function SignedIn({ member }: { member: CurrentMember }) {
  useEffect(() => applyDensity(member.density), [member.density]);
  // 不留痕迹的撤销窗口（规格 1.3）：上次离开页面时用 keepalive 发出、没收到结果的残留项，同一成员名下的用同一个 request_id 补交
  useEffect(() => void deferredSubmits.resume(member.id), [member.id]);
  return (
    <AppShell member={member}>
      <Outlet />
    </AppShell>
  );
}

/**
 * 「/」：按角色进入默认首页（PRD 4.1：坐席 / 客服主管收件箱，售后负责人 P13，知识库负责人知识库，管理员 P17）。
 * 登录前点了钉钉卡片的「打开」（记在 lib/notification-open.ts）：各种登录成功后都进「/」，在这里回到 /open
 */
const homeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/',
  beforeLoad: ({ context }) => {
    const pending = takePendingOpen();
    if (pending) throw redirect({ to: NOTIFICATION_OPEN_PATH, search: pending });
    if (context.member) throw redirect({ to: sectionPaths[context.member.home] });
  },
});

/**
 * 钉钉工作通知卡片的「打开」（G10 ⑩，合并期规格 2.6）：只有一条的进该对象；几条合成一条、打不开或还没有目标页的进默认首页并
 * 展开铃铛面板。没登录（钉钉内免登、扫码或开发登录）时先记下，登录后进「/」时回到这里。地址参数里的对象 ID 可能全是数字，
 * 路由的查询串解析会把它当数字，先换回字符串
 */
const openRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: NOTIFICATION_OPEN_PATH,
  validateSearch: (raw: Record<string, unknown>) =>
    notificationOpenSearchSchema.parse(
      Object.fromEntries(
        Object.entries(raw).map(([key, value]) => [
          key,
          typeof value === 'number' ? String(value) : value,
        ]),
      ),
    ),
  beforeLoad: async ({ context, search }) => {
    const member = await context.queryClient.ensureQueryData(currentMemberQuery);
    if (!member) {
      rememberPendingOpen(search);
      const devLogin = Boolean(await context.queryClient.ensureQueryData(devMembersQuery));
      throw redirect(signedOutTarget(devLogin, takeSessionExpired(), isInDingtalk()));
    }
    const target = notificationOpenTarget(search, member);
    if (target) {
      throw redirect({
        to: target.to,
        params: target.params,
        search: target.search,
        replace: true,
      });
    }
    requestNotificationPanel();
    throw redirect({ to: '/', replace: true });
  },
});

/** 按能力把关的页面：有能力显示页面内容，没有显示 G2（写明哪个角色能看，按钮「返回首页」） */
function PageGate({ page, children }: { page: PageDefinition; children?: ReactNode }) {
  const member = useCurrentMember();
  if (!canOpenPage(member, page)) return <Forbidden page={page} member={member} />;
  return children ?? null;
}

/** P04 工单列表：筛选、报表下钻、排序与页码写在地址栏（待办 18）；view=unassigned 打开未归属店铺队列（I17，待办 15） */
const ticketsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: pages.tickets.path,
  validateSearch: ticketsSearchSchema,
  component: () => (
    <PageGate page={pages.tickets}>
      <TicketsPage />
    </PageGate>
  ),
});

/** P05 工单详情（待办 17）：与 P04 同一项能力（查看工单），没有时显示 G2 */
const ticketDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: ticketDetailPath,
  component: function TicketDetailRoute() {
    const { number } = ticketDetailRoute.useParams();
    return (
      <PageGate page={pages.tickets}>
        <TicketDetailPage key={number} number={number} />
      </PageGate>
    );
  },
});

/**
 * 收件箱 P01–P03（待办 06）：分段、只看我的与选中的工单写在地址栏；有「处理工单」的才进得来（坐席、客服主管、售后负责人），
 * 没有时显示 G2。坐席与客服主管的默认首页落到这里（/api/me 的 home，待办 05）
 */
const inboxRoute = createRoute({
  getParentRoute: () => appRoute,
  path: pages.inbox.path,
  validateSearch: inboxSearchSchema,
  component: () => (
    <PageGate page={pages.inbox}>
      <InboxPage />
    </PageGate>
  ),
});

/**
 * P15 审批（待办 23 换掉开发占位页：页头、页签条与「人工操作清单」页签）。地址栏条件照第 59 张定的 approvals-search.ts 读
 * （页签、通知落点的审批单与清单、「已处理」的一步确认）
 */
const approvalsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: pages.approvals.path,
  validateSearch: approvalsSearchSchema,
  component: () => (
    <PageGate page={pages.approvals}>
      <ApprovalsPage />
    </PageGate>
  ),
});
/**
 * 知识库的开发占位页（待办 01）：照样按能力把关，没有时显示 G2。地址栏条件先按通知落点要用的定好（第 59 张），
 * 页面做出来时照它读
 */
const knowledgeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: pages.knowledge.path,
  validateSearch: knowledgeSearchSchema,
  component: () => (
    <PageGate page={pages.knowledge}>
      <DevPlaceholderPage page="knowledge" />
    </PageGate>
  ),
});

/** P13 登记台账：筛选条件在地址栏（点完整率筛出缺字段的已完成单，待办 21） */
const ledgerRoute = createRoute({
  getParentRoute: () => appRoute,
  path: pages.aftersalesLedger.path,
  validateSearch: ledgerSearchSchema,
  component: () => (
    <PageGate page={pages.aftersalesLedger}>
      <LedgerPage />
    </PageGate>
  ),
});

/** P18 渠道与店铺：地址栏可带要打开编辑抽屉的店铺（从 P27 点店铺进来） */
const channelsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: pages.settingsChannels.path,
  validateSearch: channelsSearchSchema,
  component: () => (
    <PageGate page={pages.settingsChannels}>
      <ChannelsPage />
    </PageGate>
  ),
});

/** P22 动作映射（待办 23）：管理员 */
const actionsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: pages.settingsActions.path,
  component: () => (
    <PageGate page={pages.settingsActions}>
      <ActionsPage />
    </PageGate>
  ),
});

/** P19 处理规则（待办 05 搭页头框架，页签由后续待办接上）：客服主管。地址栏的页签与意图先按通知落点定好（第 59 张） */
const rulesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: pages.settingsRules.path,
  validateSearch: rulesSearchSchema,
  component: () => (
    <PageGate page={pages.settingsRules}>
      <RulesPage />
    </PageGate>
  ),
});

/** 设置 · 模板（K24，合并期待办 12）：客服主管。地址栏可带店铺（P18「覆盖项」的「模板 N」按店铺筛） */
const templatesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: pages.settingsTemplates.path,
  validateSearch: templatesSearchSchema,
  component: () => (
    <PageGate page={pages.settingsTemplates}>
      <TemplatesPage />
    </PageGate>
  ),
});

/** P20 团队与权限：地址栏可带要选中的成员（从 P27 点成员进来） */
const teamRoute = createRoute({
  getParentRoute: () => appRoute,
  path: pages.settingsTeam.path,
  validateSearch: teamSearchSchema,
  component: () => (
    <PageGate page={pages.settingsTeam}>
      <TeamPage />
    </PageGate>
  ),
});

/** P25 模型（合并期待办 07）：管理员 */
const modelsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: pages.settingsModels.path,
  component: () => (
    <PageGate page={pages.settingsModels}>
      <ModelsPage />
    </PageGate>
  ),
});

/** P26 系统状态（合并期待办 07 搭骨架，第 60 张补齐）：地址栏可带打开 K26 外部调用记录抽屉的参数 */
const healthRoute = createRoute({
  getParentRoute: () => appRoute,
  path: pages.settingsHealth.path,
  validateSearch: healthSearchOf,
  component: () => (
    <PageGate page={pages.settingsHealth}>
      <HealthPage />
    </PageGate>
  ),
});

/** P17 报表（工单部分与售后成本卡，第一期的待办 24、25）：筛选条件在地址栏 */
const reportsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: pages.reports.path,
  validateSearch: reportsSearchSchema,
  component: () => (
    <PageGate page={pages.reports}>
      <ReportsPage />
    </PageGate>
  ),
});

/** P27 审计日志：筛选条件在地址栏（PRD P27） */
const auditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: pages.audit.path,
  validateSearch: auditSearchSchema,
  component: () => (
    <PageGate page={pages.audit}>
      <AuditPage />
    </PageGate>
  ),
});

/**
 * 「/aftersales」「/settings」：售后先落到 P13；设置落到菜单里有权限的第一项（管理员 P18，客服主管 P19，不显示 G2，待办 05）
 */
const aftersalesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/aftersales',
  beforeLoad: () => {
    throw redirect({ to: pages.aftersalesLedger.path });
  },
});
const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings',
  beforeLoad: ({ context }) => {
    const target = context.member ? firstSettingsPage(context.member) : null;
    throw redirect({ to: (target ?? pages.settingsChannels).path });
  },
});

const routeTree = rootRoute.addChildren([
  devLoginRoute,
  loginRoute,
  loginCallbackRoute,
  logoutRoute,
  openRoute,
  appRoute.addChildren([
    homeRoute,
    inboxRoute,
    ticketsRoute,
    ticketDetailRoute,
    aftersalesRoute,
    ledgerRoute,
    approvalsRoute,
    knowledgeRoute,
    reportsRoute,
    settingsRoute,
    channelsRoute,
    actionsRoute,
    rulesRoute,
    templatesRoute,
    teamRoute,
    modelsRoute,
    healthRoute,
    auditRoute,
  ]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({ routeTree, context: { queryClient } });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
