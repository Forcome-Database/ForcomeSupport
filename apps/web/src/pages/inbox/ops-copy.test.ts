import { readFileSync } from 'node:fs';
import { replyTypeLabels, replyTypes, waitingText } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { QUEUE } from './p01-copy';
import {
  ATTACHMENT,
  MORE,
  OWNER,
  OWNER_RESULT,
  REPEAT,
  REPLY_CARD,
  REPLY_TYPE,
  RESOLVE_RESULT,
} from './ops-copy';

/*
 * 工单操作的界面文案与原型逐字一致（合并期待办 14；CLAUDE.md「文案逐字照原型」）：读状态板 StatesInbox（I22–I24）、
 * Main（回复类型一行）与 TicketEscalated（右栏「重复联系 1 次 · 陈晨」）。回复类型四项的说明只有当前项画在板上，
 * 其余三项读原型源码 inbox_parts.py 的 REPLY_TYPE_NOTE。
 * 本张自拟、原型没有的几句（转客服主管子菜单的范围说明、没有候选时的置灰原因、加载中与加载失败）登记在
 * docs/agents/prototype.md「当期没有原型的界面」，不在这里核对。
 */

const read = (path: string) =>
  readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8');
const MAIN = read('design/Main.dc.html');
const ESCALATED = read('design/TicketEscalated.dc.html');
const STATES_INBOX = read('design/StatesInbox.dc.html');
const INBOX_PARTS = read('design/spec/pages/inbox_parts.py');

/** 原型里有这段界面文字，且是一个元素的完整文本 */
function expectText(html: string, text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('I22 负责人与「更多」菜单', () => {
  it('负责人为空时标题区的「认领」', () => {
    expectText(STATES_INBOX, OWNER.claim);
  });

  it('菜单项：转客服主管 · 标记解决 · 改派 · 强制接手；强制接手置灰的悬停原因', () => {
    for (const label of [MORE.toSupervisor, MORE.markResolved, MORE.reassign, MORE.takeOver]) {
      expectText(STATES_INBOX, label);
    }
    // 悬停说明画成「强制接手：没有其他人在编辑这张工单」
    expectText(STATES_INBOX, `${MORE.takeOver}：${MORE.takeOverNone}`);
  });

  it('改派子菜单：「陈晨（坐席）」「3 张未结」与底部的范围说明', () => {
    expectText(STATES_INBOX, MORE.candidate('陈晨', 'agent'));
    expectText(STATES_INBOX, MORE.candidate('周敏', 'supervisor'));
    expectText(STATES_INBOX, MORE.openTickets(3));
    expectText(STATES_INBOX, MORE.scope('Forcome Direct'));
  });

  it('改派的浮层：「已改派 T-20260910-0192」「负责人：李婷 → 陈晨，已记入审计日志。」', () => {
    expectText(STATES_INBOX, OWNER_RESULT.done('T-20260910-0192'));
    expectText(STATES_INBOX, OWNER_RESULT.change('李婷', '陈晨'));
  });
});

describe('I23 ① 标记解决', () => {
  it('浮层「已标记解决」「7 天无来信将于 09-16 17:20 自动关闭」', () => {
    expectText(STATES_INBOX, RESOLVE_RESULT.done);
    expectText(STATES_INBOX, RESOLVE_RESULT.autoClose('09-16 17:20'));
  });
});

describe('I24 状态标记、发送后转等外部与我方回复卡', () => {
  it('等外部的行写「已回复」，P04 的 SLA 列「在等：承运商查件 · 已等 0 天」', () => {
    expectText(STATES_INBOX, QUEUE.replied);
    const since = new Date('2026-09-10T10:41:00+08:00');
    expectText(STATES_INBOX, waitingText('carrier_inquiry', since, since));
  });

  it('发送后转「等外部」与「在等谁」', () => {
    expectText(STATES_INBOX, REPLY_TYPE.toExternal);
    expectText(STATES_INBOX, REPLY_TYPE.waitingOn);
  });

  it('我方回复卡：「经 amz-direct@forcome.com · 10:40 · 排查步骤」与「系统外回复」', () => {
    expectText(
      STATES_INBOX,
      `${REPLY_CARD.via('amz-direct@forcome.com')} · 10:40 · ${replyTypeLabels.troubleshooting}`,
    );
    expectText(STATES_INBOX, REPLY_CARD.outside);
  });

  it('附件第二行「种类 · 说明」的写法（协调者 ⑤：说明换成大小）', () => {
    // 原型示例为「视频 · 0:18 · 吸口吸力测试」，第二行是「种类 · …」的写法
    expect(STATES_INBOX).toContain(`>${ATTACHMENT.meta('视频', '0:18')} · `);
  });
});

describe('回复类型一行（Main，R-TK-03）', () => {
  it('「回复类型」与四种回复类型的说明（原型 REPLY_TYPE_NOTE）', () => {
    expectText(MAIN, REPLY_TYPE.label);
    for (const type of replyTypes) {
      expect(INBOX_PARTS).toContain(`'${replyTypeLabels[type]}': '${REPLY_TYPE.notes[type]}'`);
    }
    expectText(STATES_INBOX, REPLY_TYPE.notes.conclusive);
  });
});

describe('右栏工单信息（TicketEscalated）', () => {
  it('标题行摘要「重复联系 1 次 · 陈晨」', () => {
    expectText(ESCALATED, REPEAT.summary(1, '陈晨'));
  });
});
