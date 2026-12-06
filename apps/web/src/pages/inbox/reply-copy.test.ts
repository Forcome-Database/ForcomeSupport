import { readFileSync } from 'node:fs';
import { editLockMessages } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { CHECK, COMPOSER, CONCURRENCY, DRAFT_SAVED, EDIT_LOCK } from './reply-copy';

/*
 * 回复框的界面文案与原型逐字一致（CLAUDE.md「文案逐字照原型」，合并期待办 10）：读原型生成物 TicketEmail（P02）、TicketEscalated
 * （P03）、StatesInbox（I4、I6）、StatesInboxAI（I31）与 GlobalStates（G7、G8）。原型没画的（发送后的浮层、底栏的发信状态行、
 * 检查中）登记在 docs/agents/prototype.md「当期没有原型的界面」，不在这里核对。
 */

const read = (path: string) =>
  readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8');
const EMAIL = read('design/TicketEmail.dc.html');
const ESCALATED = read('design/TicketEscalated.dc.html');
const STATES_INBOX = read('design/StatesInbox.dc.html');
const STATES_AI = read('design/StatesInboxAI.dc.html');
const GLOBAL = read('design/GlobalStates.dc.html');

/** 原型里有这段界面文字，且是一个元素的完整文本 */
function expectText(html: string, text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('回复框（P02、P03、I4）', () => {
  it('「发送」、发信邮箱的两种写法与「发送后自动打开下一张」', () => {
    expectText(EMAIL, COMPOSER.send);
    expectText(EMAIL, COMPOSER.viaMail('support@forcome.com'));
    expectText(ESCALATED, COMPOSER.viaAmazon('Forcome Direct'));
    expectText(EMAIL, COMPOSER.autoNext);
  });

  it('字数「96 / 2000」（I4）', () => {
    expectText(STATES_INBOX, COMPOSER.counter(96));
  });
});

describe('I6 他人处理中', () => {
  it('横幅标题、说明与按钮（坐席「刷新」，客服主管「强制接手」）', () => {
    expectText(STATES_INBOX, editLockMessages.heldByOther('陈晨'));
    expectText(STATES_INBOX, EDIT_LOCK.heldDescription('10:12'));
    expectText(STATES_INBOX, EDIT_LOCK.refresh);
    expectText(STATES_INBOX, EDIT_LOCK.takeOver);
  });

  it('只读提示与底栏「陈晨 编辑中」', () => {
    expectText(STATES_INBOX, EDIT_LOCK.readonlyHint('陈晨'));
    expectText(STATES_INBOX, EDIT_LOCK.editing('陈晨'));
  });

  it('「发送」置灰的原因：原型写「申请接手或等…」，本期不做申请接手，去掉那半句（协调者 2026-12-05）', () => {
    expect(STATES_INBOX).toContain(
      '陈晨正在处理这张工单（编辑锁），申请接手或等 5 分钟无操作自动释放后可用',
    );
    expect(EDIT_LOCK.sendDisabled('陈晨')).toBe(
      '陈晨正在处理这张工单（编辑锁），等 5 分钟无操作自动释放后可用',
    );
  });
});

describe('G7 编辑期间新来信、被强制接手', () => {
  it('编辑期间客户又来了一封信', () => {
    expectText(GLOBAL, CONCURRENCY.newInboundTitle);
    expectText(GLOBAL, CONCURRENCY.newInbound('09-11 10:18', 'Mateo Rivas', 1));
    expectText(GLOBAL, CONCURRENCY.viewNew);
  });

  it('周敏已强制接手这张工单', () => {
    expectText(GLOBAL, CONCURRENCY.takenOverTitle('周敏'));
    expectText(GLOBAL, CONCURRENCY.takenOver('09-11 10:16', '周敏'));
  });
});

describe('G8 草稿已保存', () => {
  it('浮层标题与说明', () => {
    expectText(GLOBAL, DRAFT_SAVED.title);
    expectText(GLOBAL, DRAFT_SAVED.description);
  });
});

describe('I31 ③ 手写回复的回复检查与 I4 模型不可用', () => {
  it('可疑项、勾选与底栏计数', () => {
    expectText(STATES_AI, CHECK.suspicious('不越政策'));
    expectText(STATES_AI, CHECK.acknowledgeSuspicious);
    expectText(STATES_AI, CHECK.summary(3, 3, 1));
    expect(STATES_AI).toContain(CHECK.needsAcknowledge);
  });

  it('模型不可用时的勾选与说明（I4）', () => {
    expectText(STATES_INBOX, CHECK.acknowledgeUnavailable);
    expectText(STATES_INBOX, CHECK.unavailableNote);
  });

  it('规则项不通过时「发送」置灰的原因与明细的写法（I31 ②「2 处未通过：「by Friday」…；「already refunded」…」）', () => {
    expect(STATES_AI).toContain(CHECK.failedReason);
    expect(STATES_AI).toContain(`${CHECK.failedCount(2)}「by Friday」`);
    expect(STATES_AI).toContain(`${CHECK.failedSeparator}「already refunded」`);
  });
});
