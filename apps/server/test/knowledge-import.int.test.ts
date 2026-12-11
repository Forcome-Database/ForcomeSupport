import { getDemoFixture } from '@forcome/fixtures';
import { eq, sql } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runImportKnowledgeCommand } from '../src/import-knowledge-command';
import { searchKnowledge } from '../src/modules/knowledge';
import { entry, entryVersion } from '../src/modules/knowledge/schema';
import { silentLogger } from '../src/modules/core';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 知识条目批量导入（部署子命令 import-knowledge，AC-AI-40；PRD 14 节「知识准备」，合并期待办 20）：先 --dry-run 只出导入报告、
 * 不写库；正式导入的条目直接生效，每条记审计「批量导入」（来源部署命令）；重跑幂等（已有的同一条跳过）；表头缺列整体报错。
 * 表格是按原型示例数据写的合成表（店铺、负责人、意图都是示例里的）。
 */

const fixture = getDemoFixture();
const MX = fixture.stores.find((s) => s.name === 'forcome.mx')!;
const ZHOU_MIN = fixture.members.find((m) => m.name === '周敏')!;
const ZHAO_QIAN = fixture.members.find((m) => m.name === '赵倩')!;

const NOW = '2026-09-11T10:00:00+08:00';
const HEADER = ['层', '标题', '正文', '适用店铺', '语言', '渠道', '适用意图', '负责人', '有效期'];
const BATTERY = [
  '政策规则',
  '墨西哥站备用电池运输说明',
  '1. 锂电池按危险品运输，墨西哥站只能走陆运。\n2. 清关被扣超过 10 天未放行的，免费补发一块。',
  'forcome.mx',
  '西班牙语',
  '邮件',
  '未收到与异常',
  '周敏',
  '2027-03-31',
];
const MODEL_Y = [
  '产品事实表',
  'V2 与 Model Y 12V 插座兼容说明',
  '1. V2 适用车载 12V 点烟器插座，功率不超过 120W。\n2. Model Y 的 12V 插座在后备箱与中控。',
  '',
  '英语、西班牙语',
  '',
  '',
  '赵倩',
  '',
];
const ROWS = [
  BATTERY,
  MODEL_Y,
  // 示例里已有的「充电线不充电排查」（全部店铺、英西）：跳过
  [
    '故障排查树',
    '充电线不充电排查',
    '第 1 步：换一个 12V 插座再试。',
    '全部',
    '英语、西班牙语',
    '',
    '',
    '王磊',
    '',
  ],
  ['常见问题', '退货运费谁出', '由客户承担。', '', '英语', '', '', '李婷', ''],
  ['政策规则', '加拿大站退货运费', '由客户承担。', 'forcome.com', '英语', '', '', '周敏', '长期'],
  MODEL_Y,
  [
    '产品事实表',
    'V2 颜色款式',
    '只有灰色。',
    '不存在的店',
    '英',
    '短信',
    '买东西',
    '赵倩',
    '2027/02/30',
  ],
];

let t: TestHarness;
let dir: string;

const csvCell = (value: string) =>
  /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
function csv(name: string, rows: readonly (readonly string[])[]): string {
  const file = path.join(dir, name);
  writeFileSync(file, `${rows.map((row) => row.map(csvCell).join(',')).join('\n')}\n`, 'utf8');
  return file;
}

async function run(argv: readonly string[]) {
  let stdout = '';
  let stderr = '';
  const exitCode = await runImportKnowledgeCommand(
    argv,
    () => Promise.resolve({ runtime: t.runtime, stop: () => Promise.resolve() }),
    {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    },
  );
  return { exitCode, stdout, stderr };
}

const entryCount = async () => {
  const { rows } = await t.runtime.db.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM knowledge.entry`,
  );
  return rows[0]!.n;
};
const importAudits = () => t.auditRecords({ action: 'setting.knowledge_import' });
const entryTitled = async (title: string) =>
  (await t.runtime.db.select().from(entry).where(eq(entry.title, title)))[0];

beforeAll(async () => {
  t = await startTestHarness({ now: NOW });
  await t.loadFixtures();
  dir = mkdtempSync(path.join(tmpdir(), 'knowledge-import-'));
});
afterAll(() => t.close());

describe('import-knowledge（AC-AI-40）', () => {
  it('--dry-run：逐行校验，只出导入报告（多少行、哪些行报错、为什么），不写库', async () => {
    const file = csv('知识表.csv', [HEADER, ...ROWS]);
    const before = await entryCount();
    const result = await run([file, '--dry-run']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    expect(result.stdout.split('\n')).toEqual([
      '知识条目导入报告（试运行，未写库）：知识表.csv，共 7 行；将导入 2 行，跳过 1 行，有错 4 行',
      '第 2 行「墨西哥站备用电池运输说明」 将导入',
      '第 3 行「V2 与 Model Y 12V 插座兼容说明」 将导入',
      '第 4 行「充电线不充电排查」 跳过：库里已有这一条（生效中，第 2 版）',
      '第 5 行「退货运费谁出」 没导入：层：不认识「常见问题」；负责人：「李婷」不是在职的客服主管、售后负责人或知识库负责人',
      '第 6 行「加拿大站退货运费」 没导入：有效期：政策规则必须有有效期',
      '第 7 行「V2 与 Model Y 12V 插座兼容说明」 没导入：与第 3 行是同一条（同一层、同一标题、同样的适用店铺）',
      '第 8 行「V2 颜色款式」 没导入：适用店铺：没有「不存在的店」；渠道：不认识「短信」；适用意图：不认识「买东西」；有效期：写成 2027-03-31 这样的日期，或「长期」',
      '请知识库负责人核对上面每一行并签收，改好有错的行后去掉 --dry-run 正式导入。',
      '',
    ]);
    expect(await entryCount()).toBe(before);
    expect(await importAudits()).toEqual([]);
  });

  it('正式导入：条目直接生效（第 1 版），每条记审计「批量导入」（来源部署命令）；有错的行不导入、其余照常；重跑幂等', async () => {
    const file = csv('知识表.csv', [HEADER, ...ROWS]);
    const before = await entryCount();
    const first = await run([file]);
    expect(first.exitCode).toBe(1);
    expect(first.stdout.split('\n')[0]).toBe(
      '知识条目导入报告：知识表.csv，共 7 行；已导入 2 行（直接生效，每条记审计「批量导入」），跳过 1 行，没导入 4 行',
    );
    expect(first.stdout).toContain('没导入的行改好后重跑同一张表，已导入的行会跳过。');
    expect(await entryCount()).toBe(before + 2);

    const battery = await entryTitled('墨西哥站备用电池运输说明');
    expect(battery).toMatchObject({
      layer: 'policy',
      status: 'active',
      version: 1,
      storeIds: [MX.id],
      languages: ['es'],
      channels: ['email'],
      intents: ['not_received'],
      ownerId: ZHOU_MIN.id,
      validUntil: '2027-03-31',
      body: BATTERY[2],
    });
    const modelY = await entryTitled('V2 与 Model Y 12V 插座兼容说明');
    // 有效期空：一年后；适用店铺、渠道、意图空：全部
    expect(modelY).toMatchObject({
      layer: 'product_facts',
      status: 'active',
      storeIds: [],
      languages: ['en', 'es'],
      channels: [],
      intents: [],
      ownerId: ZHAO_QIAN.id,
      validUntil: '2027-09-11',
    });
    const versions = await t.runtime.db
      .select({ version: entryVersion.version, by: entryVersion.changedByName })
      .from(entryVersion)
      .where(eq(entryVersion.entryId, modelY!.id));
    expect(versions).toEqual([{ version: 1, by: '批量导入' }]);

    const audits = await importAudits();
    expect(
      audits.map((a) => [a.objectLabel, a.actorType, a.actorName, a.source, a.objectId]).sort(),
    ).toEqual(
      [
        ['知识库 · V2 与 Model Y 12V 插座兼容说明', 'system', '系统', 'command', modelY!.id],
        ['知识库 · 墨西哥站备用电池运输说明', 'system', '系统', 'command', battery!.id],
      ].sort(),
    );

    // 直接参与检索（嵌入由 worker 补；补上之前按过滤条件照常查得到）
    const found = await searchKnowledge(
      { runtime: t.runtime, clients: t.clients, logger: silentLogger },
      {
        storeId: MX.id,
        language: 'es',
        channel: 'email',
        intents: ['not_received'],
        asOf: t.clock.now(),
        query: 'batería',
      },
    );
    expect(found.entries.map((hit) => hit.id)).toContain(battery!.id);

    // 重跑：已导入的跳过，不重复、不再记审计
    const again = await run([file]);
    expect(again.stdout).toContain(
      '第 2 行「墨西哥站备用电池运输说明」 跳过：库里已有这一条（生效中，第 1 版）',
    );
    expect(again.stdout).toContain(
      '第 3 行「V2 与 Model Y 12V 插座兼容说明」 跳过：库里已有这一条（生效中，第 1 版）',
    );
    expect(await entryCount()).toBe(before + 2);
    expect(await importAudits()).toHaveLength(2);
  });

  it('全部导入或跳过时退出码为 0；.xlsx 的日期单元格按原表的年月日', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('知识');
    sheet.addRow(HEADER);
    sheet.addRow([
      '模板与素材',
      '进展回复模板 · 英语',
      'Hi {customer}, we are still checking your case and will update you by {date}.',
      'forcome.com',
      'en',
      'email',
      '订单查询、未收到与异常',
      '赵倩',
      new Date(Date.UTC(2027, 5, 30)),
    ]);
    const file = path.join(dir, '知识表.xlsx');
    await workbook.xlsx.writeFile(file);
    const result = await run([file]);
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    expect(await entryTitled('进展回复模板 · 英语')).toMatchObject({
      layer: 'template',
      validUntil: '2027-06-30',
      intents: ['order_status', 'not_received'],
      channels: ['email'],
    });
  });

  it('表头缺必填的列、参数不对、文件读不了：整体报错，一行也不导入，退出码 1', async () => {
    const before = await entryCount();
    const noOwner = csv('缺列.csv', [
      HEADER.filter((column) => column !== '负责人' && column !== '语言'),
      ['产品事实表', 'V2 重量', '1.2 公斤。', '', '', '', '', ''],
    ]);
    const missing = await run([noOwner]);
    expect(missing).toMatchObject({ exitCode: 1, stdout: '' });
    expect(missing.stderr).toContain('缺列.csv 的表头缺少：语言、负责人');
    expect((await run([])).stderr).toContain('用法：import-knowledge');
    expect((await run([noOwner, '--mapping', 'x.json'])).exitCode).toBe(1);
    expect((await run([path.join(dir, '没有这个文件.csv')])).stderr).toContain('读不了表格');
    expect(await entryCount()).toBe(before);
  });
});
