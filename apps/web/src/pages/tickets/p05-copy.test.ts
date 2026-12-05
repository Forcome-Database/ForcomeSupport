import { readFileSync } from 'node:fs';
import { contactAdmins, messageSourceLabels } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import {
  ACTOR_TAG,
  AUTO_CLOSE,
  CLOSE_RULE,
  EMPTY_VALUE,
  EVENT,
  FLOW,
  INBOUND_VIA,
  INFO,
  LETTER,
  MARK_RESULT,
  META,
  MISSING,
  ORDER,
  OUTBOUND,
  SLA,
  TIMELINE,
} from './p05-copy';

/*
 * P05 的界面文案与原型逐字一致（CLAUDE.md「文案逐字照原型」）：直接读原型生成物——第一期参照页 P05_TicketDetail（已解决）、
 * _awaiting、_customer（等客户）、_closed（已关闭）与状态板 StatesInbox（I18 与补充小样③–⑧）。待办 02 起状态换成 10 个：
 * 元信息的自动关闭与状态流转卡改核对原型画板 TicketDetail，第一期参照页上写着「待回复」、14 天规则与旧状态流转写法的几处不再核对
 * （第一期参照页只作追溯，其余各块随 P05 的后续待办改核对 TicketDetail）。原型改了而代码没跟上、或反过来，都会失败。
 */

const read = (path: string) =>
  readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8');
const RESOLVED = read('design/spec/phase1/P05_TicketDetail.dc.html');
const AWAITING = read('design/spec/phase1/P05_TicketDetail_awaiting.dc.html');
const CUSTOMER = read('design/spec/phase1/P05_TicketDetail_customer.dc.html');
const CLOSED = read('design/spec/phase1/P05_TicketDetail_closed.dc.html');
const STATES_INBOX = read('design/StatesInbox.dc.html');
const TICKET_DETAIL = read('design/TicketDetail.dc.html');
const PRD_C = read('design/spec/prd_c.md');

/** 原型里有这段界面文字，且是一个元素的完整文本 */
function expectText(html: string, text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('P05 第一期参照页（已解决 · Oliver Grant）', () => {
  it('元信息与全程记录的标题、分段筛选', () => {
    expectText(RESOLVED, META.customer('Oliver Grant'));
    expectText(RESOLVED, META.order('204-5566778-9900112'));
    expectText(RESOLVED, TIMELINE.title);
    for (const filter of Object.values(TIMELINE.filters)) expectText(RESOLVED, filter);
  });

  it('来信卡、我方回复卡、标记后的写法与事件行', () => {
    expectText(RESOLVED, `${INBOUND_VIA.amazon} · 10:12`);
    expectText(RESOLVED, OUTBOUND.sender);
    expectText(RESOLVED, `amz-direct@forcome.com · ${OUTBOUND.viaAmazon} · 10:40`);
    expect(RESOLVED).toContain(`</svg>${LETTER.marked('李婷', '09:05')}</div>`);
    expectText(RESOLVED, ACTOR_TAG.system);
    expectText(RESOLVED, ACTOR_TAG.member);
    expectText(RESOLVED, EVENT.replyDetected('等客户'));
    expectText(RESOLVED, EVENT.markedTo('李婷', '已解决'));
    expectText(RESOLVED, '09-04 周五');
    expectText(RESOLVED, MARK_RESULT.doneResolved);
  });

  it('右栏：工单信息、订单卡、SLA 结果', () => {
    for (const label of Object.values(INFO)) expectText(RESOLVED, label);
    for (const label of [
      ORDER.title,
      ORDER.items,
      ORDER.amount,
      ORDER.fulfillment,
      ORDER.promise,
      ORDER.shipTo,
      ORDER.carrier,
    ]) {
      expectText(RESOLVED, label);
    }
    expectText(RESOLVED, ORDER.synced('09:02'));
    expectText(RESOLVED, ORDER.updated('08-26'));
    expectText(RESOLVED, 'CA$67.99（≈ $49.99）');
    expectText(RESOLVED, 'MFN（自发货）');
    expectText(RESOLVED, SLA.title);
    expectText(RESOLVED, SLA.target.platform);
    expectText(RESOLVED, SLA.arrival('09-04 10:12'));
    expectText(RESOLVED, SLA.firstReply('28m'));
    expectText(RESOLVED, SLA.firstReply('6h 32m'));
    expectText(RESOLVED, SLA.noReply('李婷'));
    expectText(RESOLVED, SLA.results.met);
    expectText(RESOLVED, SLA.notCounted);
  });
});

describe('P05 原型画板 TicketDetail：元信息的自动关闭与状态流转（待办 02）', () => {
  it('元信息写「进入时刻 状态，7 天无来信将于 日期 自动关闭」', () => {
    expectText(TICKET_DETAIL, AUTO_CLOSE.planned('09-10 09:00', '已解决', CLOSE_RULE, '09-17'));
  });

  it('状态流转：卡头预计关闭、两段旁注、「展开全程 · 共 N 步」', () => {
    expectText(TICKET_DETAIL, FLOW.title);
    expectText(TICKET_DETAIL, FLOW.plannedHead('09-17'));
    expectText(TICKET_DETAIL, FLOW.joined(FLOW.notes.inbound, '致谢'));
    expect(TICKET_DETAIL).toContain(`>${FLOW.expand(8)}<svg`);
    // PRD P05 右栏：全程的最后一步「已关闭「预计 09-17 自动」」，旁注「新建」「新来信」
    expect(PRD_C).toContain(`已关闭「${FLOW.plannedStep('09-17')}」`);
    expect(PRD_C).toContain(`待审草稿（${FLOW.notes.created}）`);
    expect(PRD_C).toContain(`待审草稿（${FLOW.notes.inbound}）`);
  });
});

describe('P05 补充小样：等客户、已关闭（I18 ③–⑤）', () => {
  it('Shopify 联系表单、内部目标：来信卡右上「标记无需回复」，SLA 未到期', () => {
    expectText(AWAITING, `${INBOUND_VIA.shopify} · 09:12`);
    expect(AWAITING).toContain(`</svg>${LETTER.mark}</div>`);
    expectText(AWAITING, SLA.target.internal);
    expectText(AWAITING, SLA.remaining('22h 52m · 内部'));
    expectText(AWAITING, SLA.results.pending);
    expectText(AWAITING, ORDER.updated('08-09'));
    expectText(AWAITING, '$54.99');
  });

  it('等客户（Shopify）：我方回复卡不写「经亚马逊买家消息」，订单没有单号写「—」', () => {
    expectText(CUSTOMER, 'support@forcome.com · 10:15');
    expectText(CUSTOMER, EMPTY_VALUE);
    expect(CUSTOMER).not.toContain(ORDER.fulfillment);
  });

  it('已关闭：元信息写实际关闭时刻，没有「标记无需回复」', () => {
    expectText(CLOSED, AUTO_CLOSE.closed('09-09 10:30', '客户未回复'));
    expectText(CLOSED, EVENT.idle7('客户未回复'));
    expectText(CLOSED, '09-02 周三');
    expect(CLOSED).not.toContain(`>${LETTER.mark}<`);
  });
});

describe('StatesInbox I18 ② 与补充小样⑥–⑧', () => {
  it('SLA 结果的写法、生产厂与其他供应商来信、自动回复', () => {
    expectText(STATES_INBOX, SLA.remaining('5h 40m'));
    expectText(STATES_INBOX, '已超时 2h 05m');
    expectText(STATES_INBOX, SLA.results.missed);
    expectText(STATES_INBOX, SLA.firstReply('1d 3h'));
    for (const source of ['producer', 'other_supplier'] as const) {
      expectText(STATES_INBOX, SLA.fromSource(messageSourceLabels[source]));
      expectText(STATES_INBOX, LETTER.notCounted(messageSourceLabels[source]));
    }
    expectText(STATES_INBOX, `${INBOUND_VIA.email} · 09:58`);
    expectText(STATES_INBOX, OUTBOUND.autoReply);
  });

  it('其余事件行（没有状态变化的标记只写动作）', () => {
    expectText(STATES_INBOX, EVENT.marked('陈晨'));
    expectText(STATES_INBOX, EVENT.undone('陈晨'));
  });

  it('标记与撤销的浮层', () => {
    expectText(STATES_INBOX, MARK_RESULT.done);
    expectText(STATES_INBOX, `${MARK_RESULT.failedAction}失败：网络不可用`);
    expectText(STATES_INBOX, MARK_RESULT.stillUnmarked);
    expectText(
      STATES_INBOX,
      `${MARK_RESULT.undoFailedAction}失败：已超过撤销时限，这封来信保持无需回复`,
    );
    expectText(STATES_INBOX, MARK_RESULT.refreshed);
  });

  it('G2（其他店铺的工单）与 G3', () => {
    expectText(
      STATES_INBOX,
      MISSING.forbidden('T-20260911-0031', 'Forcome Direct', contactAdmins(['刘洋'])),
    );
    expectText(STATES_INBOX, MISSING.notFoundTitle);
    expectText(STATES_INBOX, MISSING.notFound('T-20260801-9999'));
    expectText(STATES_INBOX, MISSING.backToList);
  });
});
