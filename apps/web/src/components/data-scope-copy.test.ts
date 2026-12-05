import { readFileSync } from 'node:fs';
import { contactAdmins } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { contactAdminState, DATA_SCOPE } from './data-scope-copy';

/*
 * G7 数据范围横幅（合并期待办 05，协调者定）：标题、说明与「联系管理员」与原型 GlobalStates G7 第 4 个小样逐字一致
 * （CLAUDE.md「文案逐字照原型」）；「联系管理员」的浮层与取不到管理员时的置灰原型没有画，按协调者定的写法。
 */

const GLOBAL_STATES = readFileSync(
  new URL('../../../../design/GlobalStates.dc.html', import.meta.url),
  'utf8',
);

function expectText(text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(GLOBAL_STATES.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('G7 数据范围（范围外的工单）', () => {
  it('标题、说明（店铺名与管理员照示例数据）与「联系管理员」', () => {
    expectText(DATA_SCOPE.ticket.title);
    expectText(DATA_SCOPE.ticket.description('forcome.mx', contactAdmins(['刘洋'])));
    expectText(DATA_SCOPE.contactAdmin);
  });
});

describe('「联系管理员」：所有环境都出浮层，不调钉钉 JSAPI（协调者 2026-12-05）', () => {
  it('浮层写「请在钉钉里联系管理员」与姓名（钉钉部门），几位管理员用「、」连接；没有部门的只写姓名', () => {
    expect(contactAdminState([{ name: '刘洋', dept: 'FSH / 信息部' }])).toEqual({
      hint: '请在钉钉里联系管理员刘洋（FSH / 信息部）',
    });
    expect(
      contactAdminState([
        { name: '刘洋', dept: 'FSH / 信息部' },
        { name: '王磊', dept: '' },
      ]),
    ).toEqual({ hint: '请在钉钉里联系管理员刘洋（FSH / 信息部）、王磊' });
  });

  it('取不到管理员（接口失败或没有在职的管理员）：按钮置灰，悬停写原因', () => {
    expect(contactAdminState(null)).toEqual({ disabledReason: DATA_SCOPE.noAdmin });
    expect(contactAdminState([])).toEqual({ disabledReason: DATA_SCOPE.noAdmin });
  });
});
