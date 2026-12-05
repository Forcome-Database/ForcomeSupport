// 模块边界规则（ADR 0005）：模块只经各自 index.ts 被调用，不跨模块读写表；
// 唯一例外是 report 可以读各模块的 schema.ts（配合只读数据库角色）。
import boundaries from 'eslint-plugin-boundaries';

/** 后端模块所在目录，相对仓库根目录 */
export const MODULES_DIR = 'apps/server/src/modules';

const MODULE = { type: 'module' };

/** 店铺范围只由 org 构造（ADR 0010 修订），见下方第二段配置 */
const MEMBER_STORE_SCOPE_ONLY_IN_ORG = {
  group: ['**/core', '**/core/index'],
  importNames: ['memberStoreScope'],
  message: "店铺范围（ADR 0010）：成员的店铺范围只由 org 构造，接口里用 c.get('access').stores",
};
const moduleNamed = (name) => ({ type: 'module', captured: { name } });

/**
 * 模块依赖方向（合并期规格 1.1，ADR 0005 修订）：自上而下分层，上层可以经下层的 index.ts 调用它；
 * 反方向与同层互调一律报错——下层要让上层知道的发领域事件，或在本模块 index.ts 定义端口、由组装根注入上层实现。
 * core 与 integration 在最底层，沿用下方各自的规则（core 不依赖任何模块，integration 只依赖 core）。
 * report 不在分层里：它只读各模块的表、可以调用任何模块，别的模块都不能依赖它（否则成环）。
 * 新加模块要先在这里定层次（apps/server/test/module-boundaries.test.ts 会检查）。
 */
export const MODULE_LAYERS = [
  ['ai'],
  ['approval'],
  ['aftersales'],
  ['ticket'],
  ['channel'],
  ['order', 'factory', 'knowledge'],
  ['org'],
  ['core', 'integration'],
];

/** 每个业务模块（不含最底层）不能调用的模块：同层其他模块与所有上层模块 */
const directionPolicies = MODULE_LAYERS.slice(0, -1).flatMap((layer, i) =>
  layer.flatMap((name) => {
    const notBelow = MODULE_LAYERS.slice(0, i + 1)
      .flat()
      .filter((n) => n !== name);
    if (notBelow.length === 0) return [];
    // micromatch 只展开两项以上的花括号
    const pattern = notBelow.length === 1 ? notBelow[0] : `{${notBelow.join(',')}}`;
    return [
      {
        from: { element: moduleNamed(name) },
        disallow: { to: { element: { type: 'module', captured: { name: pattern } } } },
        message:
          '模块依赖方向（ADR 0005）：{{ from.element.captured.name }} 在 {{ to.element.captured.name }} 的下层或同层，不能调用它；要让上层知道的发领域事件，或在本模块 index.ts 定义端口由组装根注入',
      },
    ];
  }),
);

/** @type {import('eslint').Linter.Config[]} */
export const boundariesConfig = [
  {
    files: ['apps/**/*.{ts,tsx}', 'packages/**/*.{ts,tsx}'],
    plugins: { boundaries },
    settings: {
      'import/resolver': {
        typescript: {
          alwaysTryTypes: true,
          noWarnOnMultipleProjects: true,
          project: ['apps/*/tsconfig.json', 'packages/*/tsconfig.json'],
        },
      },
      // 元素按目录划分；先列更具体的，嵌套时外层成为 parents
      'boundaries/elements': [
        { type: 'module', pattern: `${MODULES_DIR}/*`, capture: ['name'], partialMatch: false },
        { type: 'server', pattern: 'apps/server/src', partialMatch: false },
        { type: 'server-test', pattern: 'apps/server/test', partialMatch: false },
        { type: 'web', pattern: 'apps/web/src', partialMatch: false },
        { type: 'package', pattern: 'packages/*', capture: ['name'], partialMatch: false },
      ],
    },
    rules: {
      'boundaries/dependencies': [
        'error',
        {
          default: 'allow',
          policies: [
            {
              from: { element: MODULE },
              disallow: {
                to: {
                  element: {
                    type: 'module',
                    captured: { name: '!{{ from.element.captured.name }}' },
                    fileInternalPath: '!index.ts',
                  },
                },
              },
              message:
                '模块边界（ADR 0005）：{{ from.element.captured.name }} 只能经 {{ to.element.captured.name }}/index.ts 调用它，不能直接引用其内部文件或读它的表',
            },
            {
              // report 用只读角色直读各模块的表（ADR 0005、0006）
              from: { element: moduleNamed('report') },
              allow: { to: { element: { type: 'module', fileInternalPath: 'schema.ts' } } },
            },
            ...directionPolicies,
            {
              from: { element: MODULE },
              disallow: { to: { element: moduleNamed('report') } },
              message: '模块依赖方向（ADR 0005）：report 只读各模块的表，别的模块不能依赖它',
            },
            {
              from: { element: moduleNamed('core') },
              disallow: { to: { element: { type: 'module', captured: { name: '!core' } } } },
              message: '模块边界（ADR 0005）：core 是基础设施层，不能依赖其他模块',
            },
            {
              from: { element: moduleNamed('integration') },
              disallow: {
                to: { element: { type: 'module', captured: { name: '!{core,integration}' } } },
              },
              message: '模块边界（ADR 0005）：integration 只能依赖 core，不能依赖业务模块',
            },
            {
              from: { element: MODULE },
              disallow: { to: { element: { type: 'server' } } },
              message: '模块边界（ADR 0005）：模块不能引用后端入口与组装代码',
            },
            {
              from: { element: { type: 'server' } },
              disallow: { to: { element: { type: 'module', fileInternalPath: '!index.ts' } } },
              message:
                '模块边界（ADR 0005）：入口只能经 {{ to.element.captured.name }}/index.ts 使用模块',
            },
            {
              from: { element: { type: 'package' } },
              disallow: {
                to: { element: { types: { anyOf: ['module', 'server', 'server-test', 'web'] } } },
              },
              message: '共享包不能依赖应用代码',
            },
            {
              from: { element: { type: 'web' } },
              disallow: {
                to: { element: { types: { anyOf: ['module', 'server', 'server-test'] } } },
              },
              message: '前端不能引用后端代码（共享的模式与类型放 packages/contracts）',
            },
          ],
        },
      ],
    },
  },
  {
    // 店铺数据范围（ADR 0010 修订）：成员的范围只由 org 按会话构造，其他模块从访问上下文取（c.get('access').stores），
    // 不能自己造一个「全部店铺」绕过范围；后台任务等系统操作用 SYSTEM_STORE_SCOPE（接口里经 access.findOwned），
    // 由评审检查调用方。
    files: [`${MODULES_DIR}/*/**/*.ts`],
    ignores: [`${MODULES_DIR}/org/**`, `${MODULES_DIR}/core/**`],
    rules: {
      'no-restricted-imports': ['error', { patterns: [MEMBER_STORE_SCOPE_ONLY_IN_ORG] }],
    },
  },
  {
    // 工单状态只能经迁移表改变（ADR 0008 修订）：状态变更记录表只由 ticket-status.ts 写，数据库再保证工单状态等于
    // 最近一条记录的目标状态，于是别处改状态的写入提交不了。同一条规则在这里要连同上一条的限制一起写
    // （平面配置里后面的规则选项覆盖前面的）。
    files: [`${MODULES_DIR}/ticket/**/*.ts`],
    ignores: [`${MODULES_DIR}/ticket/ticket-status.ts`, `${MODULES_DIR}/ticket/schema.ts`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            MEMBER_STORE_SCOPE_ONLY_IN_ORG,
            {
              group: ['./schema', '**/ticket/schema'],
              importNames: ['statusChange'],
              message:
                '工单状态只能经迁移表改变（ADR 0008）：状态与状态变更记录只由 ticket-status.ts 的 createTicket / applyTransition 写',
            },
          ],
        },
      ],
    },
  },
  {
    // 堵住「经 index.ts 转手把表交出去」的口子：入口要逐个列出导出项，且不能直接转出 schema.ts。
    // 先 import 表再按名字导出的写法 lint 查不到，靠评审把关（ADR 0005 修订）。
    files: [`${MODULES_DIR}/*/index.ts`],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ExportAllDeclaration',
          message: '模块边界（ADR 0005）：index.ts 要逐个列出对外导出的服务与类型，不能 export *',
        },
        {
          selector: 'ExportNamedDeclaration[source.value=/(^|\\/)schema$/]',
          message:
            '模块边界（ADR 0005）：index.ts 不能转出本模块的表，别的模块要经本模块的服务读写',
        },
      ],
    },
  },
];
