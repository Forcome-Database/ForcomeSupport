import { MockAgent } from 'undici';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withCallContext, type CallRecordEntry } from './call-records';
import { ExternalCallFailedError } from './faults';
import { createHttpClient } from './http';
import { WriteGuard, WriteNotAllowedError } from './write-guard';

/*
 * 出站 HTTP 客户端工厂的两件事（待办 09，规格 integration 一节）：按「系统 × 接口」限流、每次调用写一条调用记录。
 * 代理、超时与错误翻译由各客户端的测试覆盖（汇率、钉钉、Gmail）。
 */

let agent: MockAgent;
let records: CallRecordEntry[];
const recorder = {
  record: (entry: CallRecordEntry) => {
    records.push(entry);
    return Promise.resolve();
  },
};

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
  records = [];
});

afterEach(async () => {
  await agent.close();
});

describe('出站 HTTP 客户端工厂', () => {
  it('每次调用一条调用记录：成功、失败都记，查询参数里像凭证的值换成 ***，凭证类的响应体不留', async () => {
    const origin = agent.get('https://api.example.com');
    origin.intercept({ path: '/a?access_token=secret-1&page=2' }).reply(200, { ok: true });
    origin.intercept({ path: '/b' }).reply(503, 'busy');
    origin.intercept({ path: '/token', method: 'POST' }).reply(200, { access_token: 'secret-2' });
    const http = createHttpClient('example', { dispatcher: agent, recorder, storeId: 's-1' });

    await http.getJson('https://api.example.com/a?access_token=secret-1&page=2', {
      operation: 'a',
    });
    await expect(http.getText('https://api.example.com/b', { operation: 'b' })).rejects.toThrow(
      ExternalCallFailedError,
    );
    await http.postForm(
      'https://api.example.com/token',
      { grant_type: 'x' },
      { operation: 'token', secretResponse: true },
    );

    expect(
      records.map((r) => [r.system, r.operation, r.storeId, r.outcome, r.status, r.request]),
    ).toEqual([
      ['example', 'a', 's-1', 'ok', 200, 'GET https://api.example.com/a?access_token=***&page=2'],
      ['example', 'b', 's-1', 'failed', 503, 'GET https://api.example.com/b'],
      ['example', 'token', 's-1', 'ok', 200, 'POST https://api.example.com/token'],
    ]);
    expect(records[0]?.response).toBe('{"ok":true}');
    expect(records[1]?.response).toBe('busy');
    expect(JSON.stringify(records)).not.toContain('secret');
  });

  it('网络不通记为 network、没有状态码', async () => {
    const http = createHttpClient('example', { dispatcher: agent, recorder });
    await expect(
      http.getText('https://down.example.com/x', { operation: 'x' }),
    ).rejects.toMatchObject({ status: null, retryable: true });
    expect(records).toMatchObject([{ outcome: 'network', status: null }]);
  });

  it('按「系统 × 接口」限流：每秒 2 次的接口第 3 次排到 1 秒之后，别的接口不受影响', async () => {
    const origin = agent.get('https://limited.example.com');
    origin.intercept({ path: '/slow' }).reply(200, 'ok').times(3);
    origin.intercept({ path: '/other' }).reply(200, 'ok');
    const http = createHttpClient('limited', {
      dispatcher: agent,
      rateLimits: { slow: { perSecond: 2 } },
    });
    const started = performance.now();
    const finished: Record<string, number> = {};
    const timed = (key: string, url: string, operation: string) =>
      http.getText(url, { operation }).then(() => {
        finished[key] = performance.now() - started;
      });
    await Promise.all([
      timed('slow1', 'https://limited.example.com/slow', 'slow'),
      timed('slow2', 'https://limited.example.com/slow', 'slow'),
      timed('slow3', 'https://limited.example.com/slow', 'slow'),
      timed('other', 'https://limited.example.com/other', 'other'),
    ]);
    expect(finished.slow3).toBeGreaterThanOrEqual(950);
    expect(finished.other).toBeLessThan(500);
  });
});

describe('写操作守卫在出站 HTTP 工厂里默认拦（规格 1.7、ADR 0013 修订第 7 片）', () => {
  const SHOP = 'forcome-dev.myshopify.com';
  const GRAPHQL = `https://${SHOP}/admin/api/2026-01/graphql.json`;
  const closed = new WriteGuard({ allowlistOnly: true, allowlist: [] });

  function shopifyHttp(guard: WriteGuard | null) {
    return createHttpClient('shopify', {
      dispatcher: agent,
      recorder,
      storeId: 's-1',
      ...(guard ? { writeGuard: { guard, storePlatformId: SHOP } } : {}),
    });
  }

  it('没标任何选项的 POST 发往平台主机：被拦下、不发请求，记一条 blocked 的调用记录，抛不可重试的 WriteNotAllowedError', async () => {
    // MockAgent 关了真实网络、也没登记这个请求：真发出去会报网络错误，而不是守卫的错误
    const http = shopifyHttp(closed);
    await expect(
      http.postJson(GRAPHQL, { query: 'mutation { refundCreate }' }, { operation: 'refundCreate' }),
    ).rejects.toBeInstanceOf(WriteNotAllowedError);
    expect(records).toMatchObject([
      {
        system: 'shopify',
        operation: 'refundCreate',
        storeId: 's-1',
        outcome: 'blocked',
        status: null,
        request: `POST ${GRAPHQL}`,
      },
    ]);
    expect(records[0]?.response).toContain(`店铺 ${SHOP} 不在写操作白名单里`);
  });

  it('SP-API 的主机同样默认拦；带订单号的写请求按「平台标识/平台订单号」放行', async () => {
    const seller = 'A1EXAMPLESELLER';
    const feeds = 'https://sellingpartnerapi-na.amazon.com/feeds/2021-06-30/feeds';
    agent
      .get('https://sellingpartnerapi-na.amazon.com')
      .intercept({ path: '/feeds/2021-06-30/feeds', method: 'POST' })
      .reply(202, { feedId: 'F-1' });
    const http = createHttpClient('sp_api', {
      dispatcher: agent,
      recorder,
      writeGuard: {
        guard: new WriteGuard({
          allowlistOnly: true,
          allowlist: [`${seller}/114-0000000-0000001`],
        }),
        storePlatformId: seller,
      },
    });
    await expect(
      http.postJson(feeds, {}, { operation: 'createFeed', orderId: '114-0000000-0000009' }),
    ).rejects.toBeInstanceOf(WriteNotAllowedError);
    await expect(
      http.postJson(feeds, {}, { operation: 'createFeed', orderId: '114-0000000-0000001' }),
    ).resolves.toEqual({ feedId: 'F-1' });
    expect(records.map((r) => r.outcome)).toEqual(['blocked', 'ok']);
  });

  it('积加开放平台网关（*.gerpgo.com，待办 23 新加的写主机）同样默认拦：建补单按「平台标识/平台订单号」放行，标了 readOnly 的列表查询不过守卫', async () => {
    const gateway = 'https://open.gerpgo.com';
    const seller = 'A1EXAMPLESELLER';
    const origin = agent.get(gateway);
    origin
      .intercept({ path: '/api_order_open/mfnOrder/create', method: 'POST' })
      .reply(200, { code: 200, data: { orderCode: 'SO-1' } });
    origin
      .intercept({ path: '/api_order_open/foOrder/page', method: 'POST' })
      .reply(200, { code: 200, data: { total: 0, rows: [] } });
    const http = createHttpClient('jijia', {
      dispatcher: agent,
      recorder,
      // 积加是全局客户端：店铺的平台标识随每次写请求给
      writeGuard: {
        guard: new WriteGuard({
          allowlistOnly: true,
          allowlist: [`${seller}/114-0000000-0000001`],
        }),
        storePlatformId: null,
      },
    });
    const create = `${gateway}/api_order_open/mfnOrder/create`;
    await expect(
      http.postJson(
        create,
        {},
        {
          operation: 'mfnOrder.create',
          storePlatformId: seller,
          orderId: '114-0000000-0000009',
        },
      ),
    ).rejects.toBeInstanceOf(WriteNotAllowedError);
    await expect(
      http.postJson(
        create,
        {},
        {
          operation: 'mfnOrder.create',
          storePlatformId: seller,
          orderId: '114-0000000-0000001',
        },
      ),
    ).resolves.toEqual({ code: 200, data: { orderCode: 'SO-1' } });
    await expect(
      http.postJson(
        `${gateway}/api_order_open/foOrder/page`,
        {},
        {
          operation: 'foOrder.page',
          readOnly: true,
        },
      ),
    ).resolves.toEqual({ code: 200, data: { total: 0, rows: [] } });
    expect(records.map((r) => [r.operation, r.outcome])).toEqual([
      ['mfnOrder.create', 'blocked'],
      ['mfnOrder.create', 'ok'],
      ['foOrder.page', 'ok'],
    ]);
  });

  it('标了 readOnly 的 POST（GraphQL 查询、换令牌）与 GET 不过守卫；白名单里的店铺放行', async () => {
    const origin = agent.get(`https://${SHOP}`);
    origin
      .intercept({ path: '/admin/api/2026-01/graphql.json', method: 'POST' })
      .reply(200, { data: {} })
      .times(2);
    origin.intercept({ path: '/admin/api/2026-01/shop.json' }).reply(200, { shop: {} });
    await expect(
      shopifyHttp(closed).postJson(
        GRAPHQL,
        { query: '{ orders }' },
        { operation: 'orders', readOnly: true },
      ),
    ).resolves.toEqual({ data: {} });
    await expect(
      shopifyHttp(closed).getJson(`https://${SHOP}/admin/api/2026-01/shop.json`, {
        operation: 'shop',
      }),
    ).resolves.toEqual({ shop: {} });
    await expect(
      shopifyHttp(new WriteGuard({ allowlistOnly: true, allowlist: [SHOP] })).postJson(
        GRAPHQL,
        { query: 'mutation { refundCreate }' },
        { operation: 'refundCreate' },
      ),
    ).resolves.toEqual({ data: {} });
    expect(records.map((r) => r.outcome)).toEqual(['ok', 'ok', 'ok']);
  });

  it('生产环境（开关关闭）不检查', async () => {
    agent
      .get(`https://${SHOP}`)
      .intercept({ path: '/admin/api/2026-01/graphql.json', method: 'POST' })
      .reply(200, { data: {} });
    await expect(
      shopifyHttp(new WriteGuard({ allowlistOnly: false, allowlist: [] })).postJson(
        GRAPHQL,
        {},
        { operation: 'refundCreate' },
      ),
    ).resolves.toEqual({ data: {} });
  });

  it('发往平台主机的写请求、客户端没带守卫：直接拒绝，不会因为忘了接守卫而放行', async () => {
    await expect(
      shopifyHttp(null).postJson(GRAPHQL, {}, { operation: 'refundCreate' }),
    ).rejects.toThrow(/客户端没有带写操作守卫/);
    expect(records).toEqual([]);
  });

  it('不是平台主机的 POST（钉钉、Gmail、SQS）不过守卫', async () => {
    agent
      .get('https://api.dingtalk.com')
      .intercept({ path: '/v1.0/x', method: 'POST' })
      .reply(200, {});
    await expect(
      createHttpClient('dingtalk', { dispatcher: agent, recorder }).postJson(
        'https://api.dingtalk.com/v1.0/x',
        {},
        { operation: 'x' },
      ),
    ).resolves.toEqual({});
  });
});

describe('调用上下文（第 7 片）', () => {
  it('统一动作里发的调用带上幂等键、工单与审批项；别处的调用为空', async () => {
    const origin = agent.get('https://api.example.com');
    origin.intercept({ path: '/a' }).reply(200, 'ok').times(2);
    const http = createHttpClient('example', { dispatcher: agent, recorder });
    await withCallContext(
      { idempotencyKey: 'approval_item:i-1:0', ticketId: 't-1', approvalItemId: 'i-1' },
      () => http.getText('https://api.example.com/a', { operation: 'a' }),
    );
    await http.getText('https://api.example.com/a', { operation: 'a' });
    expect(records.map((r) => [r.idempotencyKey, r.ticketId, r.approvalItemId])).toEqual([
      ['approval_item:i-1:0', 't-1', 'i-1'],
      [null, null, null],
    ]);
  });
});
