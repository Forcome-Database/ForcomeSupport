import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';

/*
 * 模块边界（ADR 0005）由 lint 在 CI 强制。这里用仓库真实的 ESLint 配置，
 * 把一段代码当作某个模块的文件去检查，断言边界规则的判定。
 */
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
let eslint: ESLint;

/**
 * 第一次检查要建起带类型的 ESLint 程序（整个后端的 TypeScript 项目），全量测试并行跑时要几十秒；
 * 在这里先热身一次（单独的时限），免得算进第一个用例的 30 秒里而偶发超时（待办 09 定位）
 */
beforeAll(async () => {
  eslint = new ESLint({ cwd: repoRoot });
  await eslint.lintText('export {};\n', {
    filePath: `${repoRoot}/apps/server/src/modules/core/index.ts`,
  });
}, 180_000);

/** 以 modules/<module>/<file>（默认 index.ts）的身份检查代码，返回边界规则的报错 */
async function boundaryErrors(module: string, code: string, file = 'index.ts'): Promise<string[]> {
  const [result] = await eslint.lintText(code, {
    filePath: `${repoRoot}/apps/server/src/modules/${module}/${file}`,
  });
  return (result?.messages ?? [])
    .filter((m) =>
      ['boundaries/dependencies', 'no-restricted-syntax', 'no-restricted-imports'].includes(
        m.ruleId ?? '',
      ),
    )
    .map((m) => m.message);
}

describe('店铺数据范围只由 org 构造（ADR 0010 修订）', () => {
  it('其他模块自己造成员的店铺范围报错', async () => {
    const errors = await boundaryErrors(
      'ticket',
      `import { memberStoreScope } from '../core';
export const s = memberStoreScope({ allStores: true, storeIds: [] });
`,
    );
    expect(errors).toEqual([
      expect.stringContaining(
        "店铺范围（ADR 0010）：成员的店铺范围只由 org 构造，接口里用 c.get('access').stores",
      ),
    ]);
  });

  it('org 构造成员的范围、其他模块用类型与查询条件是允许的', async () => {
    expect(
      await boundaryErrors(
        'org',
        `import { memberStoreScope } from '../core';
export const s = memberStoreScope;
`,
      ),
    ).toEqual([]);
    expect(
      await boundaryErrors(
        'ticket',
        `import { storeScopeCondition, type StoreScope } from '../core';
export const f = (s: StoreScope) => storeScopeCondition;
`,
      ),
    ).toEqual([]);
  });
});

describe('模块边界 lint', () => {
  it('跨模块读别的模块的表（import 它的 schema.ts）报错', async () => {
    const errors = await boundaryErrors(
      'ticket',
      `import { channelSchema } from '../channel/schema';\nexport const s = channelSchema;\n`,
    );
    expect(errors).toEqual([
      '模块边界（ADR 0005）：ticket 只能经 channel/index.ts 调用它，不能直接引用其内部文件或读它的表',
    ]);
  });

  it('引用别的模块的内部文件报错，类型引用也不例外', async () => {
    const errors = await boundaryErrors(
      'aftersales',
      `import type { Tx } from '../core/runtime';\nexport type T = Tx;\n`,
    );
    expect(errors).toHaveLength(1);
  });

  it('经别的模块的 index.ts 调用是允许的', async () => {
    const errors = await boundaryErrors(
      'ticket',
      `import { transaction } from '../core';\nimport { inboundReceivedEvent } from '../channel/index';\nexport const f = [transaction, inboundReceivedEvent];\n`,
    );
    expect(errors).toEqual([]);
  });

  it('report 可以读各模块的 schema.ts（配合只读数据库角色）', async () => {
    const errors = await boundaryErrors(
      'report',
      `import { ticketSchema } from '../ticket/schema';\nimport { coreSchema } from '../core/schema';\nexport const s = [ticketSchema, coreSchema];\n`,
    );
    expect(errors).toEqual([]);
  });

  it('report 也不能引用别的模块除 schema.ts 以外的内部文件', async () => {
    const errors = await boundaryErrors(
      'report',
      `import { recordAudit } from '../core/audit';\nexport const f = recordAudit;\n`,
    );
    expect(errors).toHaveLength(1);
  });

  it('core 不能依赖业务模块；integration 只能依赖 core', async () => {
    expect(
      await boundaryErrors(
        'core',
        `import { REPORT_READER_ROLE } from '../report';\nexport const r = REPORT_READER_ROLE;\n`,
      ),
    ).toEqual(['模块边界（ADR 0005）：core 是基础设施层，不能依赖其他模块']);
    expect(
      await boundaryErrors(
        'integration',
        `import { REPORT_READER_ROLE } from '../report';\nexport const r = REPORT_READER_ROLE;\n`,
      ),
    ).toEqual(['模块边界（ADR 0005）：integration 只能依赖 core，不能依赖业务模块']);
    expect(
      await boundaryErrors(
        'integration',
        `import { transaction } from '../core';\nexport const t = transaction;\n`,
      ),
    ).toEqual([]);
  });

  it('index.ts 不能用 export * 或直接转出本模块的表', async () => {
    expect(
      await boundaryErrors(
        'channel',
        `export * from './schema';
`,
      ),
    ).toEqual(['模块边界（ADR 0005）：index.ts 要逐个列出对外导出的服务与类型，不能 export *']);
    expect(
      await boundaryErrors(
        'channel',
        `export { channelSchema } from './schema';
`,
      ),
    ).toEqual(['模块边界（ADR 0005）：index.ts 不能转出本模块的表，别的模块要经本模块的服务读写']);
  });

  it('模块不能引用后端入口与组装代码', async () => {
    const errors = await boundaryErrors(
      'ticket',
      `import { createApp } from '../../app';\nexport const a = createApp;\n`,
    );
    expect(errors).toEqual(['模块边界（ADR 0005）：模块不能引用后端入口与组装代码']);
  });
});

describe('工单状态只能经迁移表改变（ADR 0008 修订）', () => {
  const useStatusLog = `import { statusChange } from './schema';
export const s = statusChange;
`;

  it('ticket 模块里除 ticket-status.ts 以外的文件不能引用状态变更记录表', async () => {
    expect(await boundaryErrors('ticket', useStatusLog, 'merge.ts')).toEqual([
      expect.stringContaining('工单状态只能经迁移表改变（ADR 0008）'),
    ]);
  });

  it('ticket-status.ts 是状态的唯一写入口，可以引用', async () => {
    expect(await boundaryErrors('ticket', useStatusLog, 'ticket-status.ts')).toEqual([]);
  });
});

/*
 * 模块依赖方向（合并期规格 1.1，ADR 0005 修订）：自上而下分层，上层可以经下层的 index.ts 调用它，反方向与同层互调报错；
 * report 只读各模块的表，可以调用任何模块，别的模块都不能依赖它（否则成环）。这里照规格再写一遍分层，逐个模块检查。
 */
const LAYERS = [
  ['ai'],
  ['approval'],
  ['aftersales'],
  ['ticket'],
  ['channel'],
  ['order', 'factory', 'knowledge'],
  ['org'],
  ['core', 'integration'],
] as const;
const layerOf = new Map<string, number>(LAYERS.flatMap((names, i) => names.map((n) => [n, i])));

/** 规格 1.1：from 能不能调用 to 的 index.ts */
function mayDepend(from: string, to: string): boolean {
  if (from === 'report') return true;
  if (to === 'report') return false;
  if (from === 'integration' && to === 'core') return true;
  return layerOf.get(to)! > layerOf.get(from)!;
}

describe('模块依赖方向（规格 1.1，ADR 0005 修订）', () => {
  const modules = readdirSync(`${repoRoot}/apps/server/src/modules`, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  it('每个模块都在分层里（新模块要先定层次）', () => {
    expect(modules.filter((m) => m !== 'report' && !layerOf.has(m))).toEqual([]);
  });

  it.each(modules)('%s 只能调用它下层的模块，反方向与同层互调报错', async (from) => {
    const targets = modules.filter((m) => m !== from);
    const code =
      targets.map((to, i) => `import * as m${i} from '../${to}';`).join('\n') +
      `\nexport const all = [${targets.map((_, i) => `m${i}`).join(', ')}];\n`;
    const [result] = await eslint.lintText(code, {
      filePath: `${repoRoot}/apps/server/src/modules/${from}/index.ts`,
    });
    const rejected = (result?.messages ?? [])
      .filter((m) => m.ruleId === 'boundaries/dependencies')
      .map((m) => targets[m.line - 1]);
    expect(rejected.sort()).toEqual(targets.filter((to) => !mayDepend(from, to)).sort());
  });

  it('反方向引用的报错写明方向与改法', async () => {
    const reversed = (from: string, to: string) =>
      `模块依赖方向（ADR 0005）：${from} 在 ${to} 的下层或同层，不能调用它；要让上层知道的发领域事件，或在本模块 index.ts 定义端口由组装根注入`;
    expect(
      await boundaryErrors(
        'ticket',
        `import { aftersalesHandover } from '../aftersales';\nexport const a = aftersalesHandover;\n`,
      ),
    ).toEqual([reversed('ticket', 'aftersales')]);
    expect(
      await boundaryErrors(
        'order',
        `import { listFactories } from '../factory';\nexport const f = listFactories;\n`,
      ),
    ).toEqual([reversed('order', 'factory')]);
    expect(
      await boundaryErrors(
        'ai',
        `import { createReportRoutes } from '../report';\nexport const r = createReportRoutes;\n`,
      ),
    ).toEqual(['模块依赖方向（ADR 0005）：report 只读各模块的表，别的模块不能依赖它']);
  });
});
