import { z } from 'zod';
import { can, type Capability } from './capabilities';
import type { Role } from './roles';

/*
 * 顶栏分段导航、角标与默认首页（PRD 4.1 正文，合并期规格 2.6）。7 个入口按能力显示：有其中任一能力才出现，
 * 没有权限的入口不出现；多角色导航取并集。生产厂对接人只用工厂工作台，看不到这里的任何入口。
 * 角标的计数口径与实现在待办 05；这里只定哪几个入口有角标、显示给谁。
 */

export const navSections = [
  // 收件箱 P01–P03：「回复、标签、合并工单……」（坐席、客服主管、售后负责人）
  { key: 'inbox', label: '收件箱', capabilities: ['ticket.handle'] },
  { key: 'tickets', label: '工单', capabilities: ['ticket.view'] },
  { key: 'aftersales', label: '售后', capabilities: ['aftersales.view'] },
  // 审批 P15：坐席看「我发起的、人工操作清单」，客服主管与售后负责人审批
  {
    key: 'approvals',
    label: '审批',
    capabilities: [
      'approval.submit',
      'approval.approve_filing',
      'approval.approve_actions',
      'approval.execute_manual',
    ],
  },
  // 知识库 P16：坐席只读 + 提交沉淀，售后负责人维护排查树
  { key: 'knowledge', label: '知识库', capabilities: ['knowledge.maintain'] },
  { key: 'reports', label: '报表', capabilities: ['report.view'] },
  {
    key: 'settings',
    label: '设置',
    capabilities: [
      'settings.channels_team',
      'settings.supervisor',
      'settings.processing_rules',
      'settings.action_tiers',
      'settings.admin_system',
    ],
  },
] as const satisfies readonly {
  key: string;
  label: string;
  capabilities: readonly Capability[];
}[];

export type NavSection = (typeof navSections)[number]['key'];
export const navSectionSchema = z.enum(
  navSections.map((s) => s.key) as [NavSection, ...NavSection[]],
);

/** 这些角色能看到的导航入口，按顶栏顺序 */
export function navFor(memberRoles: readonly Role[]): NavSection[] {
  return navSections
    .filter((section) =>
      section.capabilities.some((capability: Capability) => can(memberRoles, capability)),
    )
    .map((section) => section.key);
}

/**
 * 导航角标（PRD 4.1 角标表）：只显示「需要当前用户处理」的数量，为 0 时不显示。这里定哪几个入口有角标、显示给哪些角色；
 * 计数口径（收件箱「待审草稿 + 转人工」、审批「待我审批 + 待我确认 + 待我执行」、售后「需我处理」）在待办 05 实现。
 */
export const navBadges = [
  { section: 'inbox', roles: ['agent', 'supervisor'] },
  { section: 'approvals', roles: ['supervisor', 'aftersales_owner', 'agent'] },
  { section: 'aftersales', roles: ['aftersales_owner'] },
] as const satisfies readonly { section: NavSection; roles: readonly Role[] }[];

/** 这些角色的导航上哪些入口显示角标（多角色取并集），按顶栏顺序 */
export function badgeSectionsFor(memberRoles: readonly Role[]): NavSection[] {
  return navSections
    .map((section) => section.key)
    .filter((key) =>
      navBadges.some(
        (badge) =>
          badge.section === key && badge.roles.some((role: Role) => memberRoles.includes(role)),
      ),
    );
}

/**
 * 默认首页的优先顺序（PRD 4.1 导航表「默认首页」列：坐席、客服主管进收件箱，售后负责人进售后，知识库负责人进知识库，
 * 管理员进报表）。多角色按「坐席 / 客服主管 → 售后负责人 → 知识库负责人 / 管理员」取第一个，同一档里也按这个顺序。
 */
const HOME_BY_ROLE: readonly (readonly [readonly Role[], NavSection])[] = [
  [['agent', 'supervisor'], 'inbox'],
  [['aftersales_owner'], 'aftersales'],
  [['knowledge_owner'], 'knowledge'],
  [['admin'], 'reports'],
];

/**
 * 登录后的默认首页（「返回首页」也回到这里）：按上面的顺序取第一个；
 * 只有生产厂对接人（只用工厂工作台，内网扫码登录被拒）或没有角色时为 null。
 */
export function homeFor(memberRoles: readonly Role[]): NavSection | null {
  const found = HOME_BY_ROLE.find(([candidates]) =>
    candidates.some((role) => memberRoles.includes(role)),
  );
  return found ? found[1] : null;
}

/**
 * 顶栏店铺范围（PRD 4.1、R-ST-06）：「全部店铺」或本人数据范围内的一个店铺。前端按成员记在本机（刷新后保持），
 * 列表的店铺筛选初始值跟随它、可再收窄；角标、全局搜索、报表按它收窄。接口里的参数名统一为 store，给了范围外的店铺按越权处理（E-24）
 */
export const topbarStoreQuerySchema = z.object({ store: z.uuid().optional() });
export type TopbarStoreQuery = z.infer<typeof topbarStoreQuerySchema>;

/**
 * GET /api/nav/badges（PRD 4.1 角标表）：当前成员导航上有角标的入口（badgeSectionsFor，按顶栏顺序）各自的数，按顶栏店铺范围算。
 * 为 0 的前端不显示。各入口的计数由对应模块挂进来（收件箱、审批、售后，待办 06、24、29 等），挂上之前为 0
 */
export const navBadgeCountsSchema = z.object({
  badges: z.array(z.object({ section: navSectionSchema, count: z.int().min(0) })),
});
export type NavBadgeCounts = z.infer<typeof navBadgeCountsSchema>;
