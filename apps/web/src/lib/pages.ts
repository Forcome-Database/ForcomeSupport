import { can, type Capability, type CurrentMember, type NavSection } from '@forcome/contracts';

/*
 * 已有的页面（PRD 4.1、4.2）：路径、无权限页面 G2 里写的页面名、进入页面需要的能力（PRD 10.1）。
 * 没有能力时页面显示 G2，写明哪个角色能看；入口（顶栏导航）由后端按同一份能力矩阵算好（/api/me 的 nav）。
 * 知识库入口在页面做出来之前落到开发占位页（待办 01；由待办 20 换成 P16；收件箱、审批已由待办 06、23 换成 P01、P15）。
 * 售后单详情、P14、P26 是站内通知的落点（第 59 张，lib/notification-landing.ts）：路径与能力先定在这里，路由与页面由各自的待办注册
 * （见各项），注册之前跳过去是路由的「未找到」。
 */
export interface PageDefinition {
  readonly path: string;
  /** G2 里的页面名（例「「渠道与店铺」只对管理员开放」） */
  readonly label: string;
  readonly capability: Capability;
}

export const pages = {
  /** 收件箱 P01–P03（待办 06）：有「处理工单」的才进得来（坐席、客服主管、售后负责人） */
  inbox: { path: '/inbox', label: '收件箱', capability: 'ticket.handle' },
  /** P04 工单列表；P05 工单详情挂在它下面（ticketDetailPath，同一项能力与 G2 页面名） */
  tickets: { path: '/tickets', label: '工单', capability: 'ticket.view' },
  /** P13 登记台账（「售后」入口先落到它） */
  aftersalesLedger: {
    path: '/aftersales/ledger',
    label: '登记台账',
    capability: 'aftersales.view',
  },
  /** 售后单详情（P08–P11 按环节显示，由第 29 张注册；协商见 aftersales-detail-search.ts）：与 P13 同一项能力「查看售后单」 */
  aftersalesDetail: {
    path: '/aftersales/$number',
    label: '售后单',
    capability: 'aftersales.view',
  },
  /** P14 内部结算（由第 41 张注册） */
  settlement: {
    path: '/aftersales/settlement',
    label: '内部结算',
    capability: 'aftersales.view',
  },
  /** P15 审批（待办 23 搭骨架）：导航上的审批入口给坐席、客服主管、售后负责人，三者都有「提交审批单」 */
  approvals: { path: '/approvals', label: '审批', capability: 'approval.submit' },
  /** 知识库（开发占位页，待办 20 换成 P16） */
  knowledge: { path: '/knowledge', label: '知识库', capability: 'knowledge.maintain' },
  /** P17 报表 */
  reports: { path: '/reports', label: '报表', capability: 'report.view' },
  /** P18 设置 · 渠道与店铺 */
  settingsChannels: {
    path: '/settings/channels',
    label: '渠道与店铺',
    capability: 'settings.channels_team',
  },
  /** P22 设置 · 动作映射（待办 23） */
  settingsActions: {
    path: '/settings/actions',
    label: '动作映射',
    capability: 'settings.admin_system',
  },
  /** P19 设置 · 处理规则（待办 05 搭页头与页签框架，五个页签由后续待办接上） */
  settingsRules: {
    path: '/settings/rules',
    label: '处理规则',
    capability: 'settings.processing_rules',
  },
  /** 设置 · 模板（K24，合并期待办 12）：客服主管 */
  settingsTemplates: {
    path: '/settings/templates',
    label: '模板',
    capability: 'settings.supervisor',
  },
  /** P20 设置 · 团队与权限 */
  settingsTeam: {
    path: '/settings/team',
    label: '团队与权限',
    capability: 'settings.channels_team',
  },
  /** P25 设置 · 模型（合并期待办 07） */
  settingsModels: {
    path: '/settings/models',
    label: '模型',
    capability: 'settings.admin_system',
  },
  /**
   * P26 设置 · 系统状态（合并期待办 07 建页面骨架与模型熔断卡，其余三张卡与 K26 抽屉随第 60 张）；地址带 calls=1 时打开 K26
   * （contracts 的 callRecordsHref，路径同 CALL_RECORDS_PAGE_PATH）
   */
  settingsHealth: {
    path: '/settings/health',
    label: '系统状态',
    capability: 'settings.admin_system',
  },
  /** P27 审计日志（从头像菜单进入） */
  audit: { path: '/audit', label: '审计日志', capability: 'audit.view' },
} as const satisfies Record<string, PageDefinition>;

/** P05 工单详情的路径（TanStack Router 的参数写法，Link 用 params: { number }；待办 17） */
export const ticketDetailPath = '/tickets/$number' as const;

/** 导航入口与默认首页的路径（顶栏顺序）：设置入口指向 /settings（进入后落到有权限的第一个设置页，lib/settings-menu.ts） */
export const sectionPaths: Record<NavSection, string> = {
  inbox: pages.inbox.path,
  tickets: pages.tickets.path,
  aftersales: pages.aftersalesLedger.path,
  approvals: pages.approvals.path,
  knowledge: pages.knowledge.path,
  reports: pages.reports.path,
  settings: '/settings',
};

/**
 * 这位成员能不能打开这个页面（PRD 10.1：有页面要的能力）。页面把关（没有时显示 G2）、P27 的对象链接与站内通知的跳转共用
 */
export function canOpenPage(member: Pick<CurrentMember, 'roles'>, page: PageDefinition): boolean {
  return can(member.roles, page.capability);
}
