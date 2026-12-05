/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  badgeSectionsFor,
  homeFor,
  navBadges,
  navFor,
  navSections,
  type NavSection,
} from './navigation';
import { roleByLabel, type Role } from './roles';

/*
 * 导航、角标与默认首页对照 PRD 4.1 正文逐格核对（合并期规格 2.3、2.6；design/spec/prd_b.md「4.1 导航与角色可见性」）：
 * - 导航表：7 个入口（行）× 5 个客服系统角色（列）与「默认首页」列；
 * - 角标表：哪几个入口有角标、显示给谁（计数口径的实现在待办 05）。
 * 多角色：导航取并集，默认首页按「坐席 / 客服主管 → 售后负责人 → 知识库负责人 / 管理员」取第一个。
 * 生产厂对接人不在表里：只用工厂工作台，看不到客服系统的任何入口。
 */

const PRD_B = readFileSync(new URL('../../../design/spec/prd_b.md', import.meta.url), 'utf8');

/** 4.1 一节里，从表头那一行起的一张表（表头、分隔行之后的各行，按格切开） */
function table(headerStart: string): { header: string[]; rows: string[][] } {
  const section = PRD_B.slice(PRD_B.indexOf('### 4.1'), PRD_B.indexOf('### 4.2'));
  const lines = section.slice(section.indexOf(headerStart)).split('\n');
  const end = lines.findIndex((line) => !line.startsWith('|'));
  const [header = [], , ...rows] = lines.slice(0, end).map((line) =>
    line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim()),
  );
  return { header, rows };
}

const sectionByLabel = (label: string): NavSection => {
  const found = navSections.find((s) => s.label === label);
  if (!found) throw new Error(`PRD 4.1 里有未知入口：${label}`);
  return found.key;
};

const roleOf = (label: string): Role => {
  const role = roleByLabel(label);
  if (!role) throw new Error(`PRD 4.1 里有未知角色：${label}`);
  return role;
};

/** 导航表：每个角色看得到的入口（格子非空）与默认首页（「默认首页」列写了这个角色的入口） */
function navTable(): { role: Role; nav: NavSection[]; home: NavSection | null }[] {
  const { header, rows } = table('| 入口 |');
  const roleLabels = header.slice(1, -1);
  return roleLabels.map((label, column) => ({
    role: roleOf(label),
    nav: rows.filter((row) => row[column + 1] !== '').map((row) => sectionByLabel(row[0] ?? '')),
    home:
      rows
        .filter((row) => (row.at(-1) ?? '').split('、').includes(label))
        .map((row) => sectionByLabel(row[0] ?? ''))[0] ?? null,
  }));
}

describe('导航与默认首页（PRD 4.1 导航表）', () => {
  const rows = navTable();
  const { rows: entries } = table('| 入口 |');

  it('7 个入口，顺序同 4.1（顶栏顺序）', () => {
    expect(entries.map((row) => row[0])).toEqual(navSections.map((s) => s.label));
    expect(navSections).toHaveLength(7);
  });

  it('表里列出客服系统的 5 个角色', () => {
    expect(rows.map((row) => row.role)).toEqual([
      'agent',
      'supervisor',
      'aftersales_owner',
      'knowledge_owner',
      'admin',
    ]);
  });

  it.each(rows.map((row) => [row.role, row] as const))('%s 的导航与默认首页同 PRD', (role, row) => {
    expect(navFor([role])).toEqual(row.nav);
    expect(homeFor([role])).toBe(row.home);
  });

  it('坐席与客服主管进收件箱、售后负责人进售后、知识库负责人进知识库、管理员进报表', () => {
    expect(homeFor(['agent'])).toBe('inbox');
    expect(homeFor(['supervisor'])).toBe('inbox');
    expect(homeFor(['aftersales_owner'])).toBe('aftersales');
    expect(homeFor(['knowledge_owner'])).toBe('knowledge');
    expect(homeFor(['admin'])).toBe('reports');
  });

  it('生产厂对接人看不到客服系统的任何入口，没有默认首页', () => {
    expect(navFor(['factory_contact'])).toEqual([]);
    expect(homeFor(['factory_contact'])).toBeNull();
    expect(homeFor([])).toBeNull();
  });

  it('多角色导航取并集，按顶栏顺序排列', () => {
    expect(navFor(['agent', 'admin'])).toEqual([
      'inbox',
      'tickets',
      'aftersales',
      'approvals',
      'knowledge',
      'reports',
      'settings',
    ]);
    expect(navFor(['knowledge_owner', 'aftersales_owner'])).toEqual([
      'inbox',
      'tickets',
      'aftersales',
      'approvals',
      'knowledge',
      'reports',
    ]);
    expect(navFor(['factory_contact', 'knowledge_owner'])).toEqual([
      'tickets',
      'knowledge',
      'reports',
    ]);
  });

  it('多角色默认首页按 坐席 / 客服主管 → 售后负责人 → 知识库负责人 / 管理员 取第一个', () => {
    expect(homeFor(['admin', 'agent'])).toBe('inbox');
    expect(homeFor(['admin', 'aftersales_owner'])).toBe('aftersales');
    expect(homeFor(['aftersales_owner', 'supervisor'])).toBe('inbox');
    expect(homeFor(['knowledge_owner', 'admin'])).toBe('knowledge');
    expect(homeFor(['admin', 'factory_contact'])).toBe('reports');
  });
});

describe('导航角标（PRD 4.1 角标表）', () => {
  const { rows } = table('| 角标 |');

  it('收件箱、审批、售后三个入口有角标，显示给的角色同 4.1', () => {
    expect(
      rows.map((row) => ({
        section: sectionByLabel(row[0] ?? ''),
        roles: new Set((row[2] ?? '').split('、').map(roleOf)),
      })),
    ).toEqual(navBadges.map((badge) => ({ section: badge.section, roles: new Set(badge.roles) })));
  });

  it('多角色取并集，按顶栏顺序；没有角标的角色为空', () => {
    expect(badgeSectionsFor(['agent'])).toEqual(['inbox', 'approvals']);
    expect(badgeSectionsFor(['aftersales_owner'])).toEqual(['aftersales', 'approvals']);
    expect(badgeSectionsFor(['knowledge_owner', 'admin'])).toEqual([]);
  });
});
