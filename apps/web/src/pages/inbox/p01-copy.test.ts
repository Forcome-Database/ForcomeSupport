import { readFileSync } from 'node:fs';
import { inboxSegmentLabels } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { CLEARED, CONTEXT, HEAD, HISTORY, NO_SELECTION, QUEUE, VIA } from './p01-copy';

/*
 * 收件箱 P01–P03 的界面文案与原型逐字一致（CLAUDE.md「文案逐字照原型」）：直接读原型生成物 Main（P01）、TicketEmail（P02）、
 * TicketEscalated（P03）与状态板 StatesInbox（I2、I9）。原型改了而代码没跟上、或反过来，都会失败。
 * 其余分段为空（SEGMENT_EMPTY）、工单信息卡展开后的「负责人」与历史展开后的「收起历史」原型没有画，不在这里核对。
 */

const read = (path: string) =>
  readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8');
const MAIN = read('design/Main.dc.html');
const EMAIL = read('design/TicketEmail.dc.html');
const ESCALATED = read('design/TicketEscalated.dc.html');
const STATES_INBOX = read('design/StatesInbox.dc.html');

/** 原型里有这段界面文字，且是一个元素的完整文本 */
function expectText(html: string, text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('P01 左栏 · 工单队列（Main）', () => {
  it('标题、开关与分段的叫法', () => {
    expectText(MAIN, QUEUE.title);
    expectText(MAIN, QUEUE.mine);
    for (const label of Object.values(inboxSegmentLabels)) expectText(MAIN, label);
  });

  it('分段下方的小字、邮件工单的「内部目标」与列表底部的两行说明', () => {
    expectText(MAIN, QUEUE.summary(4));
    expectText(MAIN, QUEUE.internalTarget);
    const footer = `${QUEUE.allListed(inboxSegmentLabels.needs_action, 4)}<br>${QUEUE.elsewhere([
      QUEUE.elsewherePart(inboxSegmentLabels.approval, 2),
      QUEUE.elsewherePart(inboxSegmentLabels.waiting, 4),
    ])}`;
    expect(MAIN).toContain(`>${footer}<`);
  });
});

describe('P01–P03 中栏 · 标题区与来信卡头', () => {
  it('SLA 胶囊：亚马逊「亚马逊 24h SLA · 剩 5h 40m」，Shopify 与邮件「内部目标 · 剩 22h 52m」，已超时「SLA · 已超时 2h 00m」（I9）', () => {
    expectText(MAIN, HEAD.slaTarget.platform);
    expectText(MAIN, HEAD.left('5h 40m'));
    expectText(EMAIL, HEAD.slaTarget.internal);
    expectText(EMAIL, HEAD.left('22h 52m'));
    expectText(ESCALATED, HEAD.left('0h 55m'));
    expectText(STATES_INBOX, HEAD.slaOverdue);
    expectText(STATES_INBOX, '已超时 2h 00m');
  });

  it('负责人为空写「未分配」', () => {
    expectText(STATES_INBOX, HEAD.unassigned);
  });

  it('历史折叠条「本工单 09-02 首次来信」「展开历史」与最新来信卡头末尾的「第 2 封来信」（P03）', () => {
    // 折叠条的说明后面接售后单那半句（随待办 29），这里只核对前半句
    expect(ESCALATED).toContain(`>${HISTORY.summary('09-02')}，已建售后单 <`);
    expectText(ESCALATED, HISTORY.expand);
    expectText(ESCALATED, `${VIA.amazon} · 09-10 11:15 · ${VIA.ordinal(2)}`);
  });

  it('来信卡头：亚马逊「亚马逊买家消息 · 时刻」，其余「服务商 · 进线邮箱 · 时刻」', () => {
    expectText(MAIN, `${VIA.amazon} · 09-10 16:00`);
    expectText(EMAIL, 'Gmail · support@forcome.com · 09-11 09:12');
  });
});

describe('P01–P03 右栏 · 工单上下文', () => {
  it('标题与三张卡的标题；订单卡的外链；工单信息折叠时的摘要', () => {
    for (const html of [MAIN, EMAIL, ESCALATED]) {
      expectText(html, CONTEXT.title);
      expectText(html, CONTEXT.customer);
      expectText(html, CONTEXT.order);
      expectText(html, CONTEXT.info);
    }
    expectText(MAIN, CONTEXT.adminLink.amazon);
    expectText(EMAIL, CONTEXT.adminLink.shopify);
    expectText(MAIN, CONTEXT.infoSummary(HEAD.slaTarget.platform, '李婷'));
  });

  it('订单卡的物流（待办 17）：P01 的「超预计送达」「最后扫描」「预计送达」、P02 的「已签收」、P03 折叠摘要「MX$889.00 · 08-27 签收」', () => {
    const words = CONTEXT.logistics;
    expectText(MAIN, words.overdue);
    expectText(MAIN, words.lastScan);
    expectText(MAIN, words.scan('09-05', 'Louisville, KY'));
    expectText(MAIN, words.expected);
    expectText(MAIN, words.expectedOverdue('09-09', 2));
    expectText(EMAIL, words.deliveredState);
    expectText(ESCALATED, CONTEXT.orderSummary('MX$889.00', CONTEXT.delivered('08-27')));
  });
});

describe('I2 队列为空（StatesInbox）', () => {
  it('需处理已清空：标题、说明与两个出口；中栏未选择工单', () => {
    expectText(STATES_INBOX, CLEARED.title);
    expectText(STATES_INBOX, CLEARED.description);
    expectText(STATES_INBOX, CLEARED.viewAll(10));
    expectText(STATES_INBOX, CLEARED.viewApproval(3));
    expectText(STATES_INBOX, NO_SELECTION.title);
    expectText(STATES_INBOX, NO_SELECTION.description);
  });
});
