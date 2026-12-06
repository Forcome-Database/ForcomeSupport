import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MODEL_NOTICES } from './model-jobs';

/*
 * 模型接入层发的两条通知与原型、PRD 逐字一致（CLAUDE.md「文案逐字照原型」）：
 * - 「AI 起草暂不可用」：全局状态板 GlobalStates 的 G10 ⑭（标题、说明、对象逐字）；
 * - 「模型实际型号变了」：原型没有画（v2.60 新增，协调者 2026-12-05 定写法），对 PRD prd_d 11.4 后「AI 类通知的写法」一段核对。
 * 「AI 起草已恢复」由第 18 张的恢复补跑发（G10 ⑭ 第二条），不在这里。
 */

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const GLOBAL_STATES = read('../../../../../design/GlobalStates.dc.html');
const PRD_D = read('../../../../../design/spec/prd_d.md');

function expectText(html: string, text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('AI 起草暂不可用（G10 ⑭、E-03）', () => {
  it('标题、说明（自 16:02 起）与对象', () => {
    expectText(GLOBAL_STATES, MODEL_NOTICES.unavailable.title);
    expectText(GLOBAL_STATES, MODEL_NOTICES.unavailable.body('16:02'));
    expectText(GLOBAL_STATES, MODEL_NOTICES.unavailable.object.label);
  });
});

describe('模型实际型号变了（规-10，PRD 11.4 v2.60）', () => {
  it('标题、说明与对象照 PRD 的示例', () => {
    const sample = `实际型号变了「${MODEL_NOTICES.drift.title('summarize')}」，说明「${MODEL_NOTICES.drift.body(
      'fallback',
      'gemini-3.5-flash',
      'gemini-3.6-flash',
      '09-11 10:05',
    )}」，对象「${MODEL_NOTICES.drift.object.label}」`;
    expect(PRD_D.includes(sample), `PRD 里没有：${sample}`).toBe(true);
  });

  it('主模型的写法', () => {
    expect(
      MODEL_NOTICES.drift.body(
        'primary',
        'deepseek-v4.1-flash',
        'deepseek-v4.2-flash',
        '09-11 10:05',
      ),
    ).toBe('主模型 deepseek-v4.1-flash 实际返回 deepseek-v4.2-flash，首次看到 09-11 10:05');
  });
});
