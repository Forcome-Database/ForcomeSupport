/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  can,
  capabilities,
  capabilityGroups,
  grantsFor,
  rolesWith,
  type Capability,
  type CapabilityDefinition,
  type Grant,
} from './capabilities';
import * as contracts from './index';
import { roleLabels, roles, type Role } from './roles';

/*
 * 能力矩阵常量与它的两个出处逐格核对（合并期规格 2.2、2.3，ADR 0010 第四批修订）：
 * - PRD 10.1「功能权限」正文表（design/spec/prd_d.md）：每一行都有对应的能力、一行一个能力，各角色的格子一致；
 *   10.1 自 D-36 起每行都是「上线」，常量不再带阶段；
 * - 原型 K17「角色权限」页签（design/spec/pages/build_settings.py 的 MATRIX）：能力的文案、分组、顺序与格子逐字一致，
 *   P20 的角色权限页签直接由常量渲染。
 * PRD 或原型改了而常量没跟上，这里会失败。
 */

const PRD_D = readFileSync(new URL('../../../design/spec/prd_d.md', import.meta.url), 'utf8');
const SETTINGS_PAGE = readFileSync(
  new URL('../../../design/spec/pages/build_settings.py', import.meta.url),
  'utf8',
);

interface PrdRow {
  readonly text: string;
  readonly stage: string;
  /** 各角色的格子，顺序同 PRD 表头（坐席 … 生产厂对接人） */
  readonly cells: readonly string[];
}

/** PRD 10.1 的表（「### 10.1」到「### 10.2」之间以「|」开头的行） */
function prdMatrix(): { header: string[]; rows: PrdRow[] } {
  const start = PRD_D.indexOf('### 10.1');
  const section = PRD_D.slice(start, PRD_D.indexOf('### 10.2', start));
  const [header = [], , ...rows] = section
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .map((line) =>
      line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
  return {
    header,
    rows: rows.map(([text = '', stage = '', ...cells]) => ({ text, stage, cells })),
  };
}

interface PrototypeRow {
  readonly text: string;
  readonly cells: readonly string[];
}

/** 原型 MATRIX：(能力, [各角色]) 与分组 MATRIX_GROUPS：(组名, (下标…)) */
function prototypeMatrix(): { rows: PrototypeRow[]; groups: { label: string; rows: number[] }[] } {
  const rows = [...SETTINGS_PAGE.matchAll(/^ {4}\('([^']+)', \[([^\]]*)\]\),$/gm)].map(
    ([, text = '', cells = '']) => ({
      text,
      cells: cells.split(',').map((cell) => cell.trim().replace(/^'|'$/g, '')),
    }),
  );
  const groupsLine = /^MATRIX_GROUPS = \[([\s\S]+?)\]$/m.exec(SETTINGS_PAGE)?.[1] ?? '';
  const groups = [...groupsLine.matchAll(/\('([^']+)', \(([\d, ]+)\)\)/g)].map(
    ([, label = '', indexes = '']) => ({
      label,
      rows: indexes
        .split(',')
        .map((i) => i.trim())
        .filter(Boolean)
        .map(Number),
    }),
  );
  return { rows, groups };
}

/** PRD 10.1 每一行对应的能力（照 10.1 手写；PRD 的行文与 K17 的文案不完全相同，K17 是去掉规则号的缩写） */
const PRD_ROW_TO_CAPABILITY: Record<string, Capability> = {
  '查看工单（列表与详情）': 'ticket.view',
  '标记来信「无需回复」': 'ticket.mark_no_reply',
  '查看与恢复已归档来信（P04「已归档来信」，R-IN，v2.50）': 'ticket.archived_mail',
  为未归属店铺的来信指定店铺: 'ticket.assign_store',
  '回复、标签、合并工单、转人工、手工新建工单、认领未分配工单、标记解决、人工重开与关闭':
    'ticket.handle',
  合并与拆分客户身份: 'customer.merge_identity',
  '改派他人工单、强制接手、调整工单优先级': 'ticket.supervise',
  '提交审批单；含报备或寄件动作时同时创建售后单（路径 B，D-27）；一步确认档的「确认执行并发送」与待执行期间撤销（R-AP-09，v2.48）':
    'approval.submit',
  '在工单上「转售后确认」（发起待确认售后单，D-25）': 'ticket.escalate_aftersales',
  审批含报备的审批单: 'approval.approve_filing',
  审批只含动作的审批单: 'approval.approve_actions',
  撤回审批单: 'approval.withdraw',
  '执行人工操作清单（兜底）': 'approval.execute_manual',
  '查看售后单、登记台账': 'aftersales.view',
  '编辑历史导入的进行中单、设为已完成（导入的单，登记人记为执行导入的成员，v2.46）':
    'aftersales.edit_open',
  '登记台账补登（已完成的单）、修改汇率': 'aftersales.backfill',
  改派售后单负责人: 'aftersales.reassign_owner',
  '取消（终止）售后单': 'aftersales.cancel',
  '手工新建售后单（P07）、确认责任与处理方式、退回继续排查': 'aftersales.process',
  '发起与录入比例协商、重开协商、退回生产厂报价、生成结算批次': 'aftersales.settle',
  '维护知识条目、素材库；审核「待审核」（按层分派，R-KB-03）': 'knowledge.maintain',
  '抽检自动发送的回复（合格 / 需修改，P04「待抽检」，R-SD-03，v2.46）': 'ticket.sample_auto_send',
  '事后抽检一步确认的审批单（合格 / 需更正，P15「已处理」，R-AP-09，v2.48）':
    'approval.sample_one_step',
  查看报表: 'report.view',
  '查看成本、承担比例与结算金额（含报表、导出、下钻与审计前后值）': 'finance.view',
  '查看审计日志（P27）': 'audit.view',
  '售后规则（P23）、标签库、模板、SLA': 'settings.supervisor',
  '处理规则（P19：发送方式、风险信号、渠道内容能力、处理说明）': 'settings.processing_rules',
  '设置动作分级（P19「动作分级」：升档、降回，R-AP-09，v2.48）': 'settings.action_tiers',
  '渠道与店铺（P18）、成员与角色、店铺数据范围（P20）': 'settings.channels_team',
  '动作映射（P22）、备用审批人与对接人（P20：销售对接人、安全事故通知对象，v2.46）、工厂账号（P24）、模型（P25）、系统状态（P26）':
    'settings.admin_system',
  '工厂工作台：本厂任务的报价、回填、答复、结算确认、留言': 'factory.portal',
};

/** K17 格子的写法：● 有权限、○ 只能看自己发起或负责的（「○ 自己登记的」写明范围）、文字为部分能力、空为无权限 */
function prototypeCell(grant: Grant | undefined): string {
  if (!grant) return '';
  if (grant.kind === 'full') return '●';
  if (grant.kind === 'own') return grant.scope ? `○ ${grant.scope}` : '○';
  return grant.label;
}

/** PRD 的「○（自己登记的）」与 K17 的「○ 自己登记的」措辞略有不同，按种类比：○ 开头的都是「只能看自己的」 */
function prdCellKind(cell: string): string {
  return cell.startsWith('○') ? '○' : cell;
}

function capability(key: Capability): CapabilityDefinition {
  const found = capabilities.find((c) => c.key === key);
  if (!found) throw new Error(`没有能力 ${key}`);
  return found;
}

describe('能力矩阵常量（PRD 10.1，ADR 0010）', () => {
  const prd = prdMatrix();

  it('PRD 10.1 的表头就是 6 个固定角色，顺序一致', () => {
    expect(prd.header.slice(2)).toEqual(roles.map((role) => roleLabels[role]));
  });

  it('PRD 10.1 正文共 32 行，每行都是「上线」（D-36，不再分阶段）', () => {
    expect(prd.rows).toHaveLength(32);
    expect(new Set(prd.rows.map((row) => row.stage))).toEqual(new Set(['上线']));
  });

  it('覆盖 PRD 10.1 的全部能力行，一行对应一个能力', () => {
    expect(prd.rows.map((row) => row.text).sort()).toEqual(
      Object.keys(PRD_ROW_TO_CAPABILITY).sort(),
    );
    expect(new Set(Object.values(PRD_ROW_TO_CAPABILITY)).size).toBe(prd.rows.length);
    expect(capabilities.map((c) => c.key).sort()).toEqual(
      Object.values(PRD_ROW_TO_CAPABILITY).sort(),
    );
  });

  it.each(prd.rows.map((row) => [row.text, row] as const))(
    '「%s」各角色的权限同 PRD',
    (_text, row) => {
      const definition = capability(PRD_ROW_TO_CAPABILITY[row.text]!);
      expect(roles.map((role) => prdCellKind(prototypeCell(definition.grants[role])))).toEqual(
        row.cells.map(prdCellKind),
      );
    },
  );

  it('文案、分组、顺序与格子逐字同原型 K17（P20 角色权限页签由常量直接渲染）', () => {
    const prototype = prototypeMatrix();
    expect(prototype.rows).toHaveLength(capabilities.length);
    expect(
      capabilities.map((c) => ({
        text: c.label,
        cells: roles.map((role) => prototypeCell(c.grants[role])),
      })),
    ).toEqual(prototype.rows);
    expect(
      capabilityGroups.map((group) => ({
        label: group.label,
        rows: capabilities.flatMap((c, i) => (c.group === group.key ? [i] : [])),
      })),
    ).toEqual(prototype.groups);
  });

  it('原型 K17 的格子与 PRD 10.1 一致（第三方核对：原型与 PRD 之间没有漂移）', () => {
    const prototype = new Map(prototypeMatrix().rows.map((row) => [row.text, row.cells]));
    for (const row of prd.rows) {
      const label = capability(PRD_ROW_TO_CAPABILITY[row.text]!).label;
      expect(prototype.get(label)?.map(prdCellKind), label).toEqual(row.cells.map(prdCellKind));
    }
  });

  it('契约没有阶段机制：不导出 CURRENT_PHASE、Phase、isLive，能力定义上没有阶段字段', () => {
    expect(Object.keys(contracts)).not.toContain('CURRENT_PHASE');
    expect(Object.keys(contracts)).not.toContain('isLive');
    for (const definition of capabilities) {
      expect(Object.keys(definition).sort()).toEqual(['grants', 'group', 'key', 'label']);
    }
    // can、grantsFor、rolesWith 只收角色与能力（没有 phase 参数；类型检查时核对）
    expectTypeOf<Parameters<typeof can>>().toEqualTypeOf<[readonly Role[], Capability]>();
    expectTypeOf<Parameters<typeof grantsFor>>().toEqualTypeOf<[readonly Role[], Capability]>();
    expectTypeOf<Parameters<typeof rolesWith>>().toEqualTypeOf<[Capability]>();
  });
});

describe('按角色判断权限（多角色取并集）', () => {
  const cases: [Role[], Capability, boolean][] = [
    [['agent'], 'ticket.mark_no_reply', true],
    [['knowledge_owner'], 'ticket.mark_no_reply', false],
    [['agent'], 'ticket.handle', true],
    [['knowledge_owner'], 'ticket.handle', false],
    [['supervisor'], 'settings.processing_rules', true],
    [['supervisor'], 'settings.action_tiers', true],
    [['supervisor'], 'ticket.sample_auto_send', true],
    [['aftersales_owner'], 'approval.sample_one_step', false],
    [['agent'], 'ticket.archived_mail', true],
    [['agent'], 'knowledge.maintain', true],
    [['factory_contact'], 'factory.portal', true],
    [['admin'], 'settings.admin_system', true],
    [['supervisor'], 'settings.admin_system', false],
    [['agent'], 'finance.view', false],
    [['supervisor'], 'finance.view', true],
    [['aftersales_owner'], 'finance.view', true],
    [['admin'], 'finance.view', false],
    [['admin'], 'settings.channels_team', true],
    [['supervisor'], 'settings.channels_team', false],
    [['agent', 'admin'], 'settings.channels_team', true],
    [['agent', 'knowledge_owner'], 'report.view', true],
    [['factory_contact'], 'finance.view', true],
    [[], 'ticket.view', false],
  ];

  it.each(cases)('%j 有「%s」：%s', (memberRoles, key, expected) => {
    expect(can(memberRoles, key)).toBe(expected);
  });

  it('有这项能力的角色按 PRD 10.1 的角色顺序（G2 写「只对……开放」）', () => {
    expect(rolesWith('ticket.handle')).toEqual(['agent', 'supervisor', 'aftersales_owner']);
    expect(rolesWith('settings.admin_system')).toEqual(['admin']);
    expect(rolesWith('knowledge.maintain')).toEqual([
      'agent',
      'supervisor',
      'aftersales_owner',
      'knowledge_owner',
    ]);
  });

  it('并集保留每个角色的权限种类，供「只能看自己的」归属校验', () => {
    expect(grantsFor(['supervisor', 'aftersales_owner'], 'aftersales.edit_open')).toEqual([
      { kind: 'own', scope: '自己登记的' },
      { kind: 'own', scope: '登记或负责的' },
    ]);
    expect(grantsFor(['agent'], 'aftersales.view')).toEqual([{ kind: 'partial', label: '只读' }]);
    expect(grantsFor(['agent'], 'knowledge.maintain')).toEqual([
      { kind: 'partial', label: '标记 FAQ 候选' },
    ]);
    expect(grantsFor(['agent'], 'settings.channels_team')).toEqual([]);
  });
});
