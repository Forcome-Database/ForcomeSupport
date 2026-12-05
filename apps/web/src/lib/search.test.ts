import type { SearchGroup } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { pages, ticketDetailPath } from './pages';
import { highlightParts, hitTarget, viewAllTarget } from './search';

const TODAY = '2026-09-11';
const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';

const tickets: SearchGroup = {
  kind: 'tickets',
  total: 7,
  since: '2026-07-13',
  hits: [{ number: 'T-20260911-0031', customer: 'Olivia Turner', status: 'handoff' }],
};
const orders: SearchGroup = {
  kind: 'orders',
  total: 1,
  since: '2026-08-01',
  hits: [{ orderNumber: '#1063', customer: 'Olivia Turner', tickets: 2, since: '2026-08-01' }],
};
const customers: SearchGroup = {
  kind: 'customers',
  total: 1,
  since: '2026-07-13',
  hits: [
    {
      customerId: CUSTOMER,
      name: 'Old Buyer',
      address: 'old@x.com',
      tickets: 2,
      since: '2026-07-13',
    },
  ],
};
const aftersales: SearchGroup = {
  kind: 'aftersales',
  total: 5,
  since: null,
  hits: [{ number: 'S-20260911-0020', customer: 'Ann', status: 'in_progress' }],
};

describe('全局搜索的落点（PRD 4.4，协调者 2026-12-05）', () => {
  it('点某条：工单号进 P05；订单号、客户进 P04 按它精确过滤并带最近来信区间；售后单号在 P13 打开编辑登记', () => {
    expect(hitTarget(tickets, tickets.hits[0]!, TODAY)).toEqual({
      to: ticketDetailPath,
      params: { number: 'T-20260911-0031' },
      search: {},
    });
    expect(hitTarget(orders, orders.hits[0]!, TODAY)).toEqual({
      to: pages.tickets.path,
      search: { order: '#1063', inbound: 'custom', from: '2026-08-01', to: TODAY },
    });
    expect(hitTarget(customers, customers.hits[0]!, TODAY)).toEqual({
      to: pages.tickets.path,
      search: { customer: CUSTOMER, inbound: 'custom', from: '2026-07-13', to: TODAY },
    });
    expect(hitTarget(aftersales, aftersales.hits[0]!, TODAY)).toEqual({
      to: pages.aftersalesLedger.path,
      search: { open: 'S-20260911-0020' },
    });
  });

  it('查看全部：工单三组进 P04 只比该组的字段、最近来信从该组最早的到今天；售后组进 P13', () => {
    expect(viewAllTarget(tickets, '2026', TODAY)).toEqual({
      to: pages.tickets.path,
      search: { q: '2026', in: 'number', inbound: 'custom', from: '2026-07-13', to: TODAY },
    });
    expect(viewAllTarget(orders, '106', TODAY).search).toMatchObject({ q: '106', in: 'order' });
    expect(viewAllTarget(customers, 'old', TODAY).search).toMatchObject({ in: 'customer' });
    expect(viewAllTarget(aftersales, 'S-2026', TODAY)).toEqual({
      to: pages.aftersalesLedger.path,
      search: {},
    });
  });
});

describe('命中字样（原型 hl()）', () => {
  it('不分大小写切出命中的几段', () => {
    expect(highlightParts('T-20260911-0031', '20260911')).toEqual([
      { text: 'T-', hit: false },
      { text: '20260911', hit: true },
      { text: '-0031', hit: false },
    ]);
    expect(highlightParts('Old Buyer', 'old b')).toEqual([
      { text: 'Old B', hit: true },
      { text: 'uyer', hit: false },
    ]);
    expect(highlightParts('aaa', 'a').filter((p) => p.hit)).toHaveLength(3);
    expect(highlightParts('abc', '  ')).toEqual([{ text: 'abc', hit: false }]);
  });
});
