import { readFileSync } from 'node:fs';
import { editLockMessages, linkMessages } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { LINK_INSERT } from '@/components/link-insert-popover';
import {
  ASSIST,
  CHECK,
  COMPOSER,
  CONCURRENCY,
  DRAFT_SAVED,
  EDIT_LOCK,
  INSERT_CARD,
  PICKER,
  SEND_FAILURE,
  SENT,
} from './reply-copy';

/*
 * 回复框的界面文案与原型逐字一致（CLAUDE.md「文案逐字照原型」，合并期待办 10）：读原型生成物 TicketEmail（P02）、TicketEscalated
 * （P03）、StatesInbox（I4、I5、I6）、StatesInboxAI（I31）与 GlobalStates（G7、G8）。原型没画的（发送后的浮层、底栏的发信状态行、
 * 检查中，I5 的几种补充写法与离开页面后的浮层）登记在 docs/agents/prototype.md「当期没有原型的界面」，不在这里核对。
 */

const read = (path: string) =>
  readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8');
const EMAIL = read('design/TicketEmail.dc.html');
const ESCALATED = read('design/TicketEscalated.dc.html');
const STATES_INBOX = read('design/StatesInbox.dc.html');
const STATES_AI = read('design/StatesInboxAI.dc.html');
const GLOBAL = read('design/GlobalStates.dc.html');
const STATES_ADMIN = read('design/StatesAdmin.dc.html');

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

describe('回复辅助（合并期待办 12：P03 与 I4 的工具行、I13、中文两栏、P02 的插入卡、K14）', () => {
  it('工具行：回复语言、用中文写（关 / 开）、插入图片与链接、亚马逊的悬停与短注', () => {
    expectText(ESCALATED, ASSIST.languageLabel);
    expectText(STATES_INBOX, ASSIST.chinese);
    expectText(ESCALATED, ASSIST.chineseOn('西班牙语'));
    expectText(STATES_INBOX, ASSIST.chineseOn('英语'));
    expectText(ESCALATED, ASSIST.insertImage);
    expectText(ESCALATED, ASSIST.insertLink);
    expect(ESCALATED.includes(`title="${ASSIST.amazonReason}"`)).toBe(true);
    expect(STATES_INBOX.includes(`title="${ASSIST.amazonReason}"`)).toBe(true);
    expectText(ESCALATED, ASSIST.amazonNote);
  });

  it('中文两栏：中文（可编辑）、字数、译文 · 将发送、生成时刻、查看回译', () => {
    expectText(ESCALATED, ASSIST.chineseLabel);
    expect(ESCALATED.includes(`>${ASSIST.chineseCounter(46)}<`)).toBe(true);
    expectText(ESCALATED, ASSIST.translationLabel('西班牙语'));
    expectText(STATES_AI, ASSIST.translationLabel('英语'));
    expectText(ESCALATED, ASSIST.generatedAt('10:20'));
    expectText(ESCALATED, ASSIST.viewBack);
  });

  it('没生成出来与重试（I4 的写法）', () => {
    expect(STATES_INBOX.includes(ASSIST.failed)).toBe(true);
    expectText(STATES_INBOX, ASSIST.retry);
  });

  it('I4 ② 模型不可用：「用中文写」置灰，悬停写原因', () => {
    expect(STATES_INBOX.includes(`title="${ASSIST.chineseUnavailable}"`)).toBe(true);
  });

  it('I13 插入链接浮层：标题、字段、按钮、报错与「插入」置灰的悬停', () => {
    expectText(STATES_INBOX, LINK_INSERT.title);
    expectText(STATES_INBOX, LINK_INSERT.url);
    expectText(STATES_INBOX, LINK_INSERT.text);
    expectText(STATES_INBOX, LINK_INSERT.cancel);
    expectText(STATES_INBOX, LINK_INSERT.insert);
    expect(STATES_INBOX.includes(`title="${LINK_INSERT.notWhitelisted}"`)).toBe(true);
    expect(STATES_INBOX.includes(linkMessages.notWhitelisted('bit.ly'))).toBe(true);
  });

  it('P02 正文下方的图片卡与链接卡', () => {
    expectText(EMAIL, INSERT_CARD.imageMeta('IMG-V2-014'));
    expect(EMAIL.includes(`${INSERT_CARD.library}</div>`)).toBe(true);
    expect(EMAIL.includes(`${INSERT_CARD.whitelist}</div>`)).toBe(true);
  });

  it('K14 素材库选择器：标题、搜索、按本工单推荐、带锁说明与按钮', () => {
    expectText(STATES_ADMIN, PICKER.title);
    expectText(STATES_ADMIN, PICKER.search);
    expectText(STATES_ADMIN, PICKER.recommended);
    expectText(STATES_ADMIN, PICKER.note);
    expectText(STATES_ADMIN, PICKER.cancel);
    expect(STATES_ADMIN.includes(PICKER.insert('IMG-V2-014'))).toBe(true);
  });
});

describe('I5 发送失败（待办 11）', () => {
  it('① 倒计时按钮与悬停说明、「立即重试」「复制草稿」与状态框', () => {
    expectText(STATES_INBOX, SEND_FAILURE.countdown(48));
    expect(STATES_INBOX).toContain(`title="${SEND_FAILURE.countdownReason(48)}"`);
    expectText(STATES_INBOX, SEND_FAILURE.retryNow);
    expectText(STATES_INBOX, SEND_FAILURE.copyDraft);
    expectText(STATES_INBOX, SEND_FAILURE.failed('10:21', 'Gmail 返回错误（503）'));
    expectText(STATES_INBOX, SEND_FAILURE.retrying(1, '待审草稿'));
  });

  it('② 待发队列：置灰按钮与悬停说明、状态框', () => {
    expectText(STATES_INBOX, SEND_FAILURE.outboxButton);
    expect(STATES_INBOX).toContain(
      `title="${SEND_FAILURE.outboxReason('support@forcome.com', '10:24')}"`,
    );
    expectText(STATES_INBOX, SEND_FAILURE.outbox('10:31', 'support@forcome.com'));
    expectText(STATES_INBOX, SEND_FAILURE.outboxDetail(2, '待审草稿'));
  });

  it('③ 3 次自动重试均失败', () => {
    expectText(STATES_INBOX, SEND_FAILURE.failed('10:42', SEND_FAILURE.exhausted(3)));
    expectText(STATES_INBOX, SEND_FAILURE.exhaustedDetail(['10:22', '10:27', '10:42'], true));
  });

  it('④ 结果不明：按钮、状态框、下注与「重新发送」的二次确认', () => {
    expectText(STATES_INBOX, SEND_FAILURE.confirmSent);
    expectText(STATES_INBOX, SEND_FAILURE.resend);
    expectText(STATES_INBOX, SEND_FAILURE.unknown('10:21'));
    expectText(STATES_INBOX, SEND_FAILURE.unknownDetail('Gmail 接口超时', '10:23', true));
    expectText(STATES_INBOX, SEND_FAILURE.unknownNote('amz-direct@forcome.com', '待审草稿'));
    expectText(STATES_INBOX, SEND_FAILURE.resendTitle);
    expectText(STATES_INBOX, SEND_FAILURE.resendBody('Sarah Mitchell', 'amz-direct@forcome.com'));
    expectText(STATES_INBOX, SEND_FAILURE.cancel);
    // 原型「Sarah Mitchell · B 版 · 10:21 第一次发送，结果不明」：手写回复没有版本，去掉「B 版 · 」
    expect(STATES_INBOX).toContain('>Sarah Mitchell · B 版 · 10:21 第一次发送，结果不明<');
    expect(SEND_FAILURE.resendMeta('Sarah Mitchell', '10:21')).toBe(
      'Sarah Mitchell · 10:21 第一次发送，结果不明',
    );
  });

  it('⑤ 未发出 · 客户又来信：卡片标题、标签、原因（分诊中）、按钮与提示', () => {
    expectText(STATES_INBOX, SEND_FAILURE.heldTitle('10:21'));
    expectText(STATES_INBOX, SEND_FAILURE.heldChip);
    expectText(STATES_INBOX, SEND_FAILURE.heldReason('Sarah Mitchell', '10:22', true));
    expectText(STATES_INBOX, SEND_FAILURE.fillBack);
    expectText(STATES_INBOX, SEND_FAILURE.viewNew);
    expectText(STATES_INBOX, SEND_FAILURE.copy);
    expectText(STATES_INBOX, SEND_FAILURE.fillHint);
    // 原型「B 版 · 李婷 10:21 点发送」：手写回复没有版本
    expectText(STATES_INBOX, `B 版 · ${SEND_FAILURE.heldMeta('李婷', '10:21')}`);
    // 别人看到的状态行用同一个标签
    expect(SENT.states.heldNewInbound).toBe(SEND_FAILURE.heldChip);
  });

  it('⑤ 工单不在分诊中：去掉「工单已回到「分诊中」，AI 正在按新来信重新起草；」（协调者 2026-12-06 定）', () => {
    expect(SEND_FAILURE.heldReason('Sarah Mitchell', '10:22', false)).toBe(
      SEND_FAILURE.heldReason('Sarah Mitchell', '10:22', true).replace(
        '工单已回到「分诊中」，AI 正在按新来信重新起草；',
        '',
      ),
    );
  });
});
