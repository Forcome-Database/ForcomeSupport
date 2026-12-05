import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONNECTION_NOTICES } from './connection-notices';

/*
 * 积加、17TRACK 连接异常与恢复的站内通知与原型逐字一致（CLAUDE.md「文案逐字照原型」）：状态板 StatesAdmin 的 K7
 * 「积加、17TRACK 连接异常与恢复的站内通知」。原型改了写法而代码没跟上、或反过来，都会失败。
 * 「已重新连接」（生产者没给补做了多少）原型没有画：只在 count 为 null 时用，第 17、23 张接上生产者后都会给数量
 */

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const STATES_ADMIN = read('../../../../../design/StatesAdmin.dc.html');

function expectText(html: string, text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('积加连接异常与恢复（K7、11.4、E-01）', () => {
  it('连接异常：标题与说明', () => {
    expectText(STATES_ADMIN, CONNECTION_NOTICES.jijia.disconnected.title);
    expectText(STATES_ADMIN, CONNECTION_NOTICES.jijia.disconnected.body);
  });

  it('恢复：标题与说明（排队的 2 个动作已按顺序执行）', () => {
    expectText(STATES_ADMIN, CONNECTION_NOTICES.jijia.recovered.title);
    expectText(STATES_ADMIN, CONNECTION_NOTICES.jijia.recovered.body(2));
  });

  it('对象：P18 · 积加 ERP', () => {
    expectText(STATES_ADMIN, CONNECTION_NOTICES.jijia.object.label);
  });
});

describe('17TRACK 连接异常与恢复（K7、11.4、E-01）', () => {
  it('连接异常：标题与说明', () => {
    expectText(STATES_ADMIN, CONNECTION_NOTICES.track17.disconnected.title);
    expectText(STATES_ADMIN, CONNECTION_NOTICES.track17.disconnected.body);
  });

  it('恢复：标题与说明（补查 12 个单号）', () => {
    expectText(STATES_ADMIN, CONNECTION_NOTICES.track17.recovered.title);
    expectText(STATES_ADMIN, CONNECTION_NOTICES.track17.recovered.body(12));
  });

  it('对象：P18 · 17TRACK', () => {
    expectText(STATES_ADMIN, CONNECTION_NOTICES.track17.object.label);
  });
});
