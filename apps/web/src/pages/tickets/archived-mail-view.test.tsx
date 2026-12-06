import { readFileSync } from 'node:fs';
import { archivedReasonLabels, type ArchivedMail } from '@forcome/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ArchivedTable } from './archived-mail-view';
import { ARCHIVED } from './p04-copy';

/*
 * P04 快捷视图「已归档来信」（原型 StatesInboxAI I33 ②，合并期待办 15）：文案读原型生成物逐字核对；表格的列、行与空状态。
 * 点「恢复成工单」后的撤销窗口与提交走 lib/deferred-submit.ts（第 04 张的测试），提交由集成测试 short-circuit.int.test.ts 覆盖。
 */

const STATES_INBOX_AI = readFileSync(
  new URL('../../../../../design/StatesInboxAI.dc.html', import.meta.url),
  'utf8',
);

function expectText(text: string) {
  expect(STATES_INBOX_AI.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

/** 原型 data.ARCHIVED_MAIL 的四行（到达是北京时间 09-11） */
const MAILS: ArchivedMail[] = [
  [
    'Amazon Seller Notifications',
    '',
    'Your listing B0C9X… has been updated',
    'platform_notification',
    '10:02',
  ],
  ['Shopify', '', 'Your weekly store report', 'platform_notification', '08:00'],
  ['', 'deals@promo-boost.io', 'Boost your Amazon ranking in 7 days', 'marketing', '07:41'],
  ["Kevin O'Neil", '', 'Re: Your order is on the way', 'platform_notification', '07:15'],
].map(([name, address, subject, reason, clock], i) => ({
  id: `00000000-0000-4000-8000-00000000000${i}`,
  from: { name: name!, address: address || 'someone@example.com' },
  subject: subject!,
  reason: reason as ArchivedMail['reason'],
  receivedAt: `2026-09-11T${clock}:00+08:00`,
  archivedUntil: '2026-10-11T10:20:00+08:00',
}));

const table = (mails: readonly ArchivedMail[] | null) =>
  renderToStaticMarkup(<ArchivedTable mails={mails} onRestore={() => {}} />);

describe('已归档来信的文案与原型逐字一致', () => {
  it('芯片、说明、表头、「恢复成工单」、平台通知与营销两种原因', () => {
    expectText(`${ARCHIVED.chip}：`);
    expectText(ARCHIVED.option(4));
    expectText(ARCHIVED.note);
    for (const column of ARCHIVED.columns) expectText(column);
    expectText(ARCHIVED.restore);
    expectText(archivedReasonLabels.platform_notification);
    expectText(archivedReasonLabels.marketing);
  });

  it('撤销浮层：说明逐字一致；标题不带工单号（协调者 2026-12-06 定，原型「已恢复成工单 T-20260911-0051」）', () => {
    expectText(ARCHIVED.undoDescription);
    expect(STATES_INBOX_AI).toContain(`>${ARCHIVED.undoTitle} T-20260911-0051<`);
  });
});

describe('已归档来信的表格', () => {
  it('四行按给的顺序：发件人写显示名（没有时写地址）、主题、归档原因徽标、到达「09-11 10:02」，右侧「恢复成工单」', () => {
    const html = table(MAILS);
    expect(html.match(/data-testid="archived-row"/g)).toHaveLength(4);
    const order = [
      'Amazon Seller Notifications',
      'Shopify',
      'deals@promo-boost.io',
      'Kevin O&#x27;Neil',
    ].map((sender) => html.indexOf(`>${sender}<`));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain('>Boost your Amazon ranking in 7 days<');
    expect(html).toContain('>营销与垃圾<');
    expect(html).toContain('>09-11 10:02<');
    expect(html.match(/恢复成工单<\/button>/g)).toHaveLength(4);
  });

  it('退信与自动回复两种原因的写法（原型没画，协调者定）', () => {
    const html = table([
      { ...MAILS[0]!, reason: 'bounce' },
      { ...MAILS[1]!, id: '00000000-0000-4000-8000-0000000000b1', reason: 'auto_reply' },
    ]);
    expect(html).toContain('>退信<');
    expect(html).toContain('>自动回复<');
  });

  it('为空写「没有已归档来信」；加载中两行骨架', () => {
    expect(table([])).toContain(`>${ARCHIVED.empty}<`);
    const loading = table(null);
    expect(loading).toContain('aria-busy="true"');
    expect(loading.match(/data-slot="skeleton"/g)).toHaveLength(10);
  });
});
