import { roles, type Role } from './roles';

/*
 * 能力矩阵（PRD 10.1「功能权限」，ADR 0010）：前端据此显示入口与按钮，后端据此强制；一个成员可有多个角色，权限取并集。
 * 一项能力对应 PRD 10.1 的一行（v2.50 起 32 行）；文案、分组与顺序照原型 K17「角色权限」页签（P20 由本常量直接渲染）。
 * PRD 正文自 D-36 起不分阶段（10.1 每行都是「上线」），能力不带阶段，是否可用只看角色（合并期规格 2.1，ADR 0010 第四批修订）。
 * 「○ 只能看自己发起或负责的」与「只读」之类的部分权限，能力判断只回答「有没有」，归属与只读由业务模块再校验。
 * 每项能力的注释写 10.1 那一行的原文（键名沿用第一期的；第 1 片新增与改名的键见 ADR 0010「修订（第 1 片落地）」）。
 */

/** 一个角色对一项能力的权限（K17 的格子；没有权限就不出现） */
export type Grant =
  /** ● 有权限 */
  | { readonly kind: 'full' }
  /** ○ 只能看自己发起或负责的；scope 写明范围（如「自己登记的」） */
  | { readonly kind: 'own'; readonly scope?: string }
  /** 文字：部分能力（如「只读」「本厂部分」） */
  | { readonly kind: 'partial'; readonly label: string };

export const capabilityGroups = [
  { key: 'ticket', label: '工单' },
  { key: 'approval', label: '审批' },
  { key: 'aftersales', label: '售后' },
  { key: 'knowledge', label: '知识' },
  { key: 'report', label: '报表' },
  { key: 'settings', label: '设置' },
  { key: 'factory', label: '工厂' },
] as const;
export type CapabilityGroup = (typeof capabilityGroups)[number]['key'];

export interface CapabilityDefinition {
  readonly key: string;
  readonly group: CapabilityGroup;
  /** K17 的能力文案（10.1 那一行去掉规则号、决策号、版本号的缩写） */
  readonly label: string;
  readonly grants: Readonly<Partial<Record<Role, Grant>>>;
}

const full: Grant = { kind: 'full' };
const own = (scope?: string): Grant => (scope ? { kind: 'own', scope } : { kind: 'own' });
const partial = (label: string): Grant => ({ kind: 'partial', label });

const capabilityList = [
  // 工单
  {
    // 10.1「查看工单（列表与详情）」
    key: 'ticket.view',
    group: 'ticket',
    label: '查看工单（列表与详情）',
    grants: {
      agent: full,
      supervisor: full,
      aftersales_owner: full,
      knowledge_owner: partial('只读'),
    },
  },
  {
    // 10.1「标记来信「无需回复」」
    key: 'ticket.mark_no_reply',
    group: 'ticket',
    label: '标记来信「无需回复」',
    grants: { agent: full, supervisor: full },
  },
  {
    // 10.1「查看与恢复已归档来信（P04「已归档来信」，R-IN，v2.50）」（第 1 片新增）
    key: 'ticket.archived_mail',
    group: 'ticket',
    label: '查看与恢复已归档来信（P04「已归档来信」）',
    grants: { agent: full, supervisor: full },
  },
  {
    // 10.1「为未归属店铺的来信指定店铺」
    key: 'ticket.assign_store',
    group: 'ticket',
    label: '为未归属店铺的来信指定店铺',
    grants: { supervisor: full },
  },
  {
    // 10.1「回复、标签、合并工单、转人工、手工新建工单、认领未分配工单、标记解决、人工重开与关闭」
    key: 'ticket.handle',
    group: 'ticket',
    label: '回复、标签、合并、转人工、手工新建、认领、标记解决、重开与关闭',
    grants: { agent: full, supervisor: full, aftersales_owner: full },
  },
  {
    // 10.1「合并与拆分客户身份」
    key: 'customer.merge_identity',
    group: 'ticket',
    label: '合并与拆分客户身份',
    grants: { agent: full, supervisor: full, aftersales_owner: full },
  },
  {
    // 10.1「改派他人工单、强制接手、调整工单优先级」
    key: 'ticket.supervise',
    group: 'ticket',
    label: '改派他人工单、强制接手、调整工单优先级',
    grants: { supervisor: full },
  },
  {
    // 10.1「抽检自动发送的回复（合格 / 需修改，P04「待抽检」，R-SD-03，v2.46）」（第 1 片新增）
    key: 'ticket.sample_auto_send',
    group: 'ticket',
    label: '抽检自动发送的回复（P04「待抽检」）',
    grants: { supervisor: full },
  },
  // 审批
  {
    // 10.1「提交审批单；含报备或寄件动作时同时创建售后单（路径 B，D-27）；一步确认档的「确认执行并发送」与待执行期间撤销（R-AP-09，v2.48）」
    key: 'approval.submit',
    group: 'approval',
    label: '提交审批单；提交时同时创建售后单（路径 B）；一步确认的「确认执行并发送」与撤销',
    grants: { agent: full, supervisor: full, aftersales_owner: full },
  },
  {
    // 10.1「审批含报备的审批单」
    key: 'approval.approve_filing',
    group: 'approval',
    label: '审批含报备的审批单',
    grants: { supervisor: full },
  },
  {
    // 10.1「审批只含动作的审批单」
    key: 'approval.approve_actions',
    group: 'approval',
    label: '审批只含动作的审批单',
    grants: { supervisor: full, aftersales_owner: full },
  },
  {
    // 10.1「撤回审批单」
    key: 'approval.withdraw',
    group: 'approval',
    label: '撤回审批单',
    grants: { agent: own(), supervisor: own(), aftersales_owner: own() },
  },
  {
    // 10.1「执行人工操作清单（兜底）」
    key: 'approval.execute_manual',
    group: 'approval',
    label: '执行人工操作清单（兜底）',
    grants: { agent: own(), supervisor: own(), aftersales_owner: own() },
  },
  {
    // 10.1「事后抽检一步确认的审批单（合格 / 需更正，P15「已处理」，R-AP-09，v2.48）」（第 1 片新增）
    key: 'approval.sample_one_step',
    group: 'approval',
    label: '事后抽检一步确认的审批单（P15「已处理」）',
    grants: { supervisor: full },
  },
  // 售后
  {
    // 10.1「查看售后单、登记台账」
    key: 'aftersales.view',
    group: 'aftersales',
    label: '查看售后单、登记台账',
    grants: { agent: partial('只读'), supervisor: full, aftersales_owner: full },
  },
  {
    // 10.1「编辑历史导入的进行中单、设为已完成（导入的单，登记人记为执行导入的成员，v2.46）」
    key: 'aftersales.edit_open',
    group: 'aftersales',
    label: '编辑历史导入的进行中单、设为已完成',
    grants: { supervisor: own('自己登记的'), aftersales_owner: own('登记或负责的') },
  },
  {
    // 10.1「登记台账补登（已完成的单）、修改汇率」
    key: 'aftersales.backfill',
    group: 'aftersales',
    label: '登记台账补登（已完成的单）、修改汇率',
    grants: { aftersales_owner: full },
  },
  {
    // 10.1「改派售后单负责人」
    key: 'aftersales.reassign_owner',
    group: 'aftersales',
    label: '改派售后单负责人',
    grants: { supervisor: full, aftersales_owner: full },
  },
  {
    // 10.1「取消（终止）售后单」
    key: 'aftersales.cancel',
    group: 'aftersales',
    label: '取消（终止）售后单',
    grants: { supervisor: full, aftersales_owner: full },
  },
  {
    // 10.1「在工单上「转售后确认」（发起待确认售后单，D-25）」
    key: 'ticket.escalate_aftersales',
    group: 'aftersales',
    label: '在工单上「转售后确认」',
    grants: { agent: full, supervisor: full },
  },
  {
    // 10.1「手工新建售后单（P07）、确认责任与处理方式、退回继续排查」
    key: 'aftersales.process',
    group: 'aftersales',
    label: '手工新建售后单、确认责任与处理方式、退回继续排查',
    grants: { supervisor: full, aftersales_owner: full },
  },
  {
    // 10.1「发起与录入比例协商、重开协商、退回生产厂报价、生成结算批次」
    key: 'aftersales.settle',
    group: 'aftersales',
    label: '发起与录入比例协商、重开协商、退回生产厂报价、生成结算批次',
    grants: { aftersales_owner: full },
  },
  // 知识
  {
    // 10.1「维护知识条目、素材库；审核「待审核」（按层分派，R-KB-03）」
    key: 'knowledge.maintain',
    group: 'knowledge',
    label: '维护知识条目、素材库；审核「待审核」',
    grants: {
      agent: partial('标记 FAQ 候选'),
      supervisor: partial('审核政策规则'),
      aftersales_owner: partial('维护与审核排查树'),
      knowledge_owner: full,
    },
  },
  // 报表（成本可见与审计日志都是「看数据」的能力，原型归入报表组）
  {
    // 10.1「查看报表」
    key: 'report.view',
    group: 'report',
    label: '查看报表',
    grants: { supervisor: full, aftersales_owner: full, knowledge_owner: full, admin: full },
  },
  {
    // 10.1「查看成本、承担比例与结算金额（含报表、导出、下钻与审计前后值）」
    key: 'finance.view',
    group: 'report',
    label: '查看成本、承担比例与结算金额（含报表、导出、下钻与审计前后值）',
    grants: { supervisor: full, aftersales_owner: full, factory_contact: partial('本厂部分') },
  },
  {
    // 10.1「查看审计日志（P27）」
    key: 'audit.view',
    group: 'report',
    label: '查看审计日志（P27）',
    grants: {
      agent: own(),
      supervisor: full,
      aftersales_owner: own(),
      knowledge_owner: own(),
      admin: full,
    },
  },
  // 设置
  {
    // 10.1「售后规则（P23）、标签库、模板、SLA」
    key: 'settings.supervisor',
    group: 'settings',
    label: '售后规则（P23）、标签库、模板、SLA',
    grants: { supervisor: full },
  },
  {
    // 10.1「处理规则（P19：发送方式、风险信号、渠道内容能力、处理说明）」
    key: 'settings.processing_rules',
    group: 'settings',
    label: '处理规则（P19：发送方式、风险信号、渠道内容能力、处理说明）',
    grants: { supervisor: full },
  },
  {
    // 10.1「设置动作分级（P19「动作分级」：升档、降回，R-AP-09，v2.48）」（第 1 片新增）
    key: 'settings.action_tiers',
    group: 'settings',
    label: '设置动作分级（P19「动作分级」：升档、降回）',
    grants: { supervisor: full },
  },
  {
    // 10.1「渠道与店铺（P18）、成员与角色、店铺数据范围（P20）」
    key: 'settings.channels_team',
    group: 'settings',
    label: '渠道与店铺（P18）、成员与角色、店铺数据范围（P20）',
    grants: { admin: full },
  },
  {
    // 10.1「动作映射（P22）、备用审批人与对接人（P20：销售对接人、安全事故通知对象，v2.46）、工厂账号（P24）、模型（P25）、系统状态（P26）」
    // （第 1 片把第一期带阶段的键名改成这个，仍是一行，不拆，合并期规格 2.1）
    key: 'settings.admin_system',
    group: 'settings',
    label:
      '动作映射（P22）、备用审批人与对接人（P20）、工厂账号（P24）、模型（P25）、系统状态（P26）',
    grants: { admin: full },
  },
  // 工厂
  {
    // 10.1「工厂工作台：本厂任务的报价、回填、答复、结算确认、留言」
    key: 'factory.portal',
    group: 'factory',
    label: '工厂工作台：本厂任务的报价、回填、答复、结算确认、留言',
    grants: { factory_contact: full },
  },
] as const satisfies readonly CapabilityDefinition[];

export type Capability = (typeof capabilityList)[number]['key'];

/** 全部能力，按 K17 的分组与顺序 */
export const capabilities: readonly (CapabilityDefinition & { readonly key: Capability })[] =
  capabilityList;

const byKey = new Map<string, CapabilityDefinition>(capabilities.map((c) => [c.key, c]));

function definitionOf(capability: Capability): CapabilityDefinition {
  const definition = byKey.get(capability);
  if (!definition) throw new Error(`未定义的能力：${capability}`);
  return definition;
}

/**
 * 这些角色对一项能力的权限（多角色取并集，按 PRD 10.1 的角色顺序列出各角色的权限种类）；
 * 都没有权限时为空。「○」的归属校验由调用方按权限种类完成。
 */
export function grantsFor(memberRoles: readonly Role[], capability: Capability): Grant[] {
  const { grants } = definitionOf(capability);
  return roles.flatMap((role) => {
    const grant = memberRoles.includes(role) ? grants[role] : undefined;
    return grant ? [grant] : [];
  });
}

/**
 * 这些角色是否有这项能力（任一角色有即可，「○」与文字的部分权限也算有）。
 * 财务字段的可见性不要用它判断：生产厂对接人的「本厂部分」也算有 finance.view，客服系统里要用 canViewFinance。
 */
export function can(memberRoles: readonly Role[], capability: Capability): boolean {
  return grantsFor(memberRoles, capability).length > 0;
}

/** 有这项能力的角色，按 PRD 10.1 的角色顺序；无权限页面 G2 用它写明「只对谁开放」 */
export function rolesWith(capability: Capability): Role[] {
  return roles.filter((role) => can([role], capability));
}
