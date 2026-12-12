import { readFileSync } from 'node:fs';
import { instructionSections, publishBlockedReason } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import {
  EXAMPLES,
  HEADER,
  INTENT_LIST,
  PUBLISH_CONFIRM,
  PUBLISH_NOTE,
  SECTION,
  STRUCTURED,
  SUGGESTIONS,
} from './k21-copy';

/*
 * P19「处理说明」页签（K21）的界面文案与原型 StatesAdmin K21 逐字一致（CLAUDE.md「文案逐字照原型」，合并期待办 43）。
 * 原型没画、代理补的（编辑框、从工单添加、历史版本与对比、回滚确认、处置后的一行、浮层）不在这里核对，登记在待办 43 的 Comments。
 */

const STATES_ADMIN = readFileSync(
  new URL('../../../../../design/StatesAdmin.dc.html', import.meta.url),
  'utf8',
);

/** 原型里一段完整的文字（前后是标签） */
function expectText(text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(STATES_ADMIN.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

/** 跟在图标或圆点后面的文字（前面是 </svg> 或 </div>） */
function expectTail(text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(STATES_ADMIN.includes(`${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('K21 处理说明页签', () => {
  it('左栏意图列表', () => {
    expectText(INTENT_LIST.title);
    expectText(INTENT_LIST.count(12));
    expectText(INTENT_LIST.published(4));
    expectText(INTENT_LIST.draft(5));
  });

  it('头部：版本行、编辑中的说明、店铺下拉、历史版本与对比、发布', () => {
    expectText(HEADER.published(4, '09-08', '周敏'));
    expectTail(HEADER.draft(5));
    expectText(HEADER.editing(5));
    expectText(HEADER.store);
    expectTail(HEADER.history);
    expectTail(HEADER.publish(5));
    expectText(publishBlockedReason(2));
  });

  it('五段的标题与店铺覆盖芯片', () => {
    for (const section of instructionSections) expectText(SECTION.label(section));
    expectTail(SECTION.overrideChip('Forcome Direct'));
  });

  it('正反例：标题、从工单添加、类型、判定与说明', () => {
    expectText(EXAMPLES.title);
    expectTail(EXAMPLES.add);
    expectText(EXAMPLES.kind('positive'));
    expectText(EXAMPLES.kind('negative'));
    expectText(EXAMPLES.verdict('本意图 · 轨迹停滞'));
    expectText(EXAMPLES.note);
  });

  it('本周修改建议：卡头、改哪一段、忽略与采纳', () => {
    expectTail(SUGGESTIONS.badge);
    expectText(SUGGESTIONS.adoptInto(5));
    expectText(SUGGESTIONS.item('schemes'));
    expectTail(SUGGESTIONS.ignore);
    expectTail(SUGGESTIONS.adopt);
  });

  it('结构化部分与发布说明', () => {
    expectText(STRUCTURED.title);
    expectTail(STRUCTURED.readOnly);
    expectText(PUBLISH_NOTE);
  });

  it('发布的二次确认（③）', () => {
    expectText(PUBLISH_CONFIRM.title('order_status', 3, null));
    expectText(PUBLISH_CONFIRM.description);
    expectText(PUBLISH_CONFIRM.regression);
    expectText(PUBLISH_CONFIRM.regressionPassed(3));
    expectText(PUBLISH_CONFIRM.judge);
    expectText(PUBLISH_CONFIRM.judgeLine(4.4, 2, 4.3));
    expectTail(PUBLISH_CONFIRM.cancel);
    expectTail(PUBLISH_CONFIRM.confirm(3));
  });
});
