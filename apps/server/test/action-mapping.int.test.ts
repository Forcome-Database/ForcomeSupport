import {
  actionMappingSchema,
  auditLogSchema,
  channelSettingsSchema,
  connectionTestResultSchema,
  SHOPIFY_WRITE_DENIED,
  type ActionMapping,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { transaction } from '../src/modules/core';
import {
  actionCapability,
  clearShopifyScopeCache,
  JIJIA_CONNECTION,
  recordConnectionPoll,
  shopifyClient,
  type FakeShopify,
} from '../src/modules/integration';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * P22 动作映射与 actionCapability（待办 23；规格 3.2 integration.action_mapping、actionCapability、HTTP /api/settings/action-mapping，
 * PRD 6.2、R-AP-08、K7，原型 SettingsActions）：
 * - GET：10 个统一动作 × 两类店铺，没保存过的格取默认映射（原型逐字）；积加连接异常时积加的格标「连接异常」（K7）；
 * - PUT 底部统一保存：只收能改的格（经审批执行的写动作在接口上的格），只能在该格的接口与人工操作清单之间改；按版本条件写入，
 *   任何一格对不上整批 409；记审计「设置 · 修改动作映射」；只有管理员；
 * - actionCapability：读映射；Shopify 店铺的写动作另看 write_orders（没授权的不能执行，原因照 P18 写法）；
 * - P18 Shopify 卡「写权限 write_orders」行与测试连接的 writeUnauthorized（规格 6.2「accessScopes 检测」）。
 * 同一个库上的用例按顺序进行。
 */

const fixture = getDemoFixture();
const storeNamed = (name: string) => fixture.stores.find((s) => s.name === name)!;
const DIRECT = storeNamed('Forcome Direct');
const MX = storeNamed('forcome.mx');

let t: TestHarness;
let admin: ApiClient;
let supervisor: ApiClient;
let shopify: FakeShopify;

beforeAll(async () => {
  t = await startTestHarness();
  await t.loadFixtures();
  admin = await t.loginAs('管理员');
  supervisor = await t.loginAs('客服主管');
  shopify = t.clients.fake(shopifyClient);
  clearShopifyScopeCache();
});

afterAll(async () => {
  clearShopifyScopeCache();
  await t.close();
});

async function mapping(client: ApiClient = admin): Promise<ActionMapping> {
  const res = await client.get('/api/settings/action-mapping');
  expect(res.status).toBe(200);
  return actionMappingSchema.parse(await res.json());
}

function row(data: ActionMapping, action: string) {
  return data.rows.find((r) => r.action === action)!;
}

describe('GET /api/settings/action-mapping', () => {
  it('10 行 × 两类店铺，默认映射照原型 SettingsActions；风险等级与执行方式只读', async () => {
    const data = await mapping();
    expect(
      data.rows.map((r) => [r.label, r.amazon.label, r.shopify.label, r.riskLevel, r.execution]),
    ).toEqual([
      ['查订单', 'SP-API（订单镜像）', 'Admin API（订单镜像）', 'read_only', '直接查询，不需审批'],
      ['查物流', '17TRACK', '17TRACK', 'read_only', '直接查询，不需审批'],
      ['查库存', '积加（易仓）', '积加（易仓）', 'read_only', '直接查询，不需审批'],
      [
        '回复客户',
        '店铺邮箱 · 中转',
        '店铺邮箱',
        'by_send_mode',
        '自动发送或待审草稿（见处理规则）',
      ],
      [
        '创建售后出库单',
        '积加（易仓）',
        '积加（易仓）',
        'high',
        '主管审批或一步确认（按 P19「动作分级」），通过后执行',
      ],
      ['订单备注', '系统内备注', 'Admin API', 'low', '直接执行，记入工单日志'],
      [
        '退款',
        'SP-API',
        'Admin API',
        'high',
        '主管审批或一步确认（按 P19「动作分级」），通过后执行',
      ],
      [
        '改地址',
        '平台不支持',
        'Admin API',
        'high',
        '主管审批或一步确认（按 P19「动作分级」），通过后执行',
      ],
      [
        '取消',
        'SP-API',
        'Admin API',
        'high',
        '主管审批或一步确认（按 P19「动作分级」），通过后执行',
      ],
      [
        '查件',
        '人工操作清单（暂无接口）',
        '人工操作清单（暂无接口）',
        'low',
        '回复发出时生成人工操作清单，指派给发送人',
      ],
    ]);
    // 能改的格：写动作在接口上的格；下拉只有该格的接口与人工操作清单
    const editable = data.rows.flatMap((r) =>
      (['amazon', 'shopify'] as const).filter((p) => r[p].editable).map((p) => `${r.action}:${p}`),
    );
    expect(editable).toEqual([
      'create_outbound:amazon',
      'create_outbound:shopify',
      'order_note:shopify',
      'refund:amazon',
      'refund:shopify',
      'change_address:shopify',
      'cancel:amazon',
      'cancel:shopify',
    ]);
    expect(row(data, 'refund').amazon.options).toEqual([
      { executor: 'sp_api', label: 'SP-API' },
      { executor: 'manual_task', label: '人工操作清单' },
    ]);
    // 平台不支持：悬停写原因
    expect(row(data, 'change_address').amazon).toMatchObject({
      executor: 'unsupported',
      editable: false,
      unsupportedReason: '亚马逊不允许卖家改地址：草稿引导买家取消后重新下单',
    });
    // 积加还没轮询过：连接状态按正常（E-01 只在连接异常时排队）
    expect(row(data, 'inventory_lookup').amazon.connection).toBe('ok');
    expect(row(data, 'refund').amazon.connection).toBeNull();
  });

  it('积加连接异常时，积加的格标「连接异常」（K7）', async () => {
    for (let i = 0; i < 3; i += 1) {
      await transaction(t.runtime, (tx) =>
        recordConnectionPoll(tx, JIJIA_CONNECTION, {
          ok: false,
          error: new Error('积加 foOrder.page：调用超时'),
        }),
      );
    }
    const data = await mapping();
    expect(row(data, 'inventory_lookup').amazon.connection).toBe('abnormal');
    expect(row(data, 'create_outbound').shopify.connection).toBe('abnormal');
    await transaction(t.runtime, (tx) => recordConnectionPoll(tx, JIJIA_CONNECTION, { ok: true }));
    await t.runJobs();
    expect(row(await mapping(), 'inventory_lookup').amazon.connection).toBe('ok');
  });

  it('只有管理员：客服主管 403', async () => {
    expect((await supervisor.get('/api/settings/action-mapping')).status).toBe(403);
    expect(
      (
        await supervisor.put('/api/settings/action-mapping', {
          changes: [{ action: 'refund', platform: 'amazon', executor: 'manual_task', version: 0 }],
        })
      ).status,
    ).toBe(403);
  });
});

describe('PUT /api/settings/action-mapping（底部统一保存）', () => {
  it('把亚马逊退款改成人工操作清单：版本加 1，记审计「修改动作映射」', async () => {
    const res = await admin.put('/api/settings/action-mapping', {
      changes: [{ action: 'refund', platform: 'amazon', executor: 'manual_task', version: 0 }],
    });
    expect(res.status).toBe(200);
    const saved = actionMappingSchema.parse(await res.json());
    expect(row(saved, 'refund').amazon).toMatchObject({
      executor: 'manual_task',
      label: '人工操作清单',
      version: 1,
    });
    const [audit] = await t.auditRecords({ action: 'setting.action_mapping' });
    expect(audit).toMatchObject({
      actorType: 'member',
      objectType: 'setting',
      objectId: 'action_mapping',
      objectLabel: '动作映射',
    });
    const p27 = auditLogSchema.parse(
      await (await admin.get('/api/audit?period=today&type=setting')).json(),
    );
    expect(
      p27.entries
        .filter((e) => e.objectLabel === '动作映射')
        .map((e) => [e.actionLabel, e.summary]),
    ).toEqual([
      ['修改动作映射', '接口映射：退款 · 亚马逊店铺：SP-API → 退款 · 亚马逊店铺：人工操作清单'],
    ]);
  });

  it('actionCapability 按映射：改成人工操作清单的不调接口', async () => {
    const capability = await actionCapability(
      t.runtime.db,
      t.clients,
      { id: DIRECT.id, platform: 'amazon', adapterMode: 'fake' },
      'refund',
      t.clock.now(),
    );
    expect(capability).toEqual({
      action: 'refund',
      platform: 'amazon',
      executor: 'manual_task',
      riskLevel: 'high',
      available: true,
      reason: null,
    });
  });

  it('同一格被别人先改过：拿旧版本保存整批 409，不改任何格', async () => {
    const res = await admin.put('/api/settings/action-mapping', {
      changes: [
        { action: 'cancel', platform: 'amazon', executor: 'manual_task', version: 0 },
        { action: 'refund', platform: 'amazon', executor: 'sp_api', version: 0 },
      ],
    });
    expect(res.status).toBe(409);
    const data = await mapping();
    expect(row(data, 'cancel').amazon.executor).toBe('sp_api');
    expect(row(data, 'refund').amazon).toMatchObject({ executor: 'manual_task', version: 1 });
  });

  it('改了不能改的格或改成别的接口：400，写明哪一格', async () => {
    const locked = await admin.put('/api/settings/action-mapping', {
      changes: [
        { action: 'order_lookup', platform: 'amazon', executor: 'manual_task', version: 0 },
      ],
    });
    expect(locked.status).toBe(400);
    expect(await locked.json()).toMatchObject({
      fields: { 'changes.0': '查订单在这类店铺上不能改映射' },
    });
    const wrong = await admin.put('/api/settings/action-mapping', {
      changes: [{ action: 'refund', platform: 'shopify', executor: 'sp_api', version: 0 }],
    });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({
      fields: { 'changes.0': '只能改成该平台的接口或人工操作清单' },
    });
  });

  it('资质到位后改回接口', async () => {
    const res = await admin.put('/api/settings/action-mapping', {
      changes: [{ action: 'refund', platform: 'amazon', executor: 'sp_api', version: 1 }],
    });
    expect(res.status).toBe(200);
    expect(row(actionMappingSchema.parse(await res.json()), 'refund').amazon).toMatchObject({
      executor: 'sp_api',
      version: 2,
    });
  });
});

describe('Shopify 写权限 write_orders（规格 6.2；P18 Shopify 卡、actionCapability）', () => {
  async function shopifyCard() {
    const data = channelSettingsSchema.parse(
      await (await admin.get('/api/channel/settings')).json(),
    );
    return data.channels.find((c) => c.kind === 'shopify')!;
  }

  it('都授权了：P18「2 个店铺已授权」；actionCapability 可执行', async () => {
    expect((await shopifyCard()).writeAccess).toEqual({ authorized: 2, unauthorized: [] });
    expect(
      await actionCapability(
        t.runtime.db,
        t.clients,
        { id: MX.id, platform: 'shopify', adapterMode: 'fake' },
        'refund',
        t.clock.now(),
      ),
    ).toMatchObject({ executor: 'shopify_admin', available: true, reason: null });
  });

  it('forcome.mx 没授权：缓存 10 分钟内仍按上次；测试连接强制重查——成功浮层带未授权的店铺，P18 写「forcome.mx 未授权」，写动作不能执行', async () => {
    shopify.denyWrite(MX.id);
    expect((await shopifyCard()).writeAccess).toEqual({ authorized: 2, unauthorized: [] });

    const res = await admin.post('/api/channel/connection-tests/shopify');
    expect(res.status).toBe(200);
    expect(connectionTestResultSchema.parse(await res.json())).toMatchObject({
      kind: 'shopify',
      writeUnauthorized: ['forcome.mx'],
    });
    expect((await shopifyCard()).writeAccess).toEqual({
      authorized: 1,
      unauthorized: ['forcome.mx'],
    });
    const store = { id: MX.id, platform: 'shopify', adapterMode: 'fake' } as const;
    for (const action of ['refund', 'change_address', 'cancel', 'order_note'] as const) {
      expect(
        await actionCapability(t.runtime.db, t.clients, store, action, t.clock.now()),
      ).toMatchObject({ available: false, reason: SHOPIFY_WRITE_DENIED });
    }
    // 读不受影响
    expect(
      await actionCapability(t.runtime.db, t.clients, store, 'order_lookup', t.clock.now()),
    ).toMatchObject({ available: true });
  });
});
