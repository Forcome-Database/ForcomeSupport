import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CHANNEL_ALERT_COPY,
  channelAlertCopy,
  SEND_ONLY_ALERT_COPY,
  VIEW_CHANNEL_STATUS,
} from './channel-alert-copy';

/*
 * 全站横幅与原型逐字一致（CLAUDE.md「文案逐字照原型」）：G4（GlobalStates，坐席视角，没有按钮）与 K7（StatesAdmin，
 * 管理员视角，带「查看渠道状态」）是同一种写法（待办 09 Q1 用户确认）。原型的示例时刻为 09-11 10:05。
 */

const read = (path: string) =>
  readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
const GLOBAL_STATES = read('design/GlobalStates.dc.html');
const STATES_ADMIN = read('design/StatesAdmin.dc.html');
/** PRD 正文（原型没画的写法以它为准：Shopify 横幅完整版） */
const PRD = read('design/spec/prd_c.md');

function expectIn(text: string, part: string) {
  expect(text.includes(part), `没有「${part}」`).toBe(true);
}

function expectText(html: string, text: string | undefined) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('G4 集成中断横幅（K7 同一写法）', () => {
  it('Gmail：标题与说明', () => {
    const gmail = CHANNEL_ALERT_COPY.gmail;
    for (const html of [GLOBAL_STATES, STATES_ADMIN]) {
      expectText(html, gmail.title);
      expectText(html, gmail.description('09-11 10:05'));
    }
  });

  it('163 企业邮箱：标题与说明（K20 补充小样，D-28，待办 34 原型 G4_BANNER_QIYE）', () => {
    const qiye = CHANNEL_ALERT_COPY.qiye163;
    expectText(STATES_ADMIN, qiye.title);
    expectText(STATES_ADMIN, qiye.description('09-11 10:05'));
  });

  it('亚马逊：标题与说明（完整版照 K7，合并期第 7 片：已批准的退款、取消排队）', () => {
    const amazon = CHANNEL_ALERT_COPY.amazon;
    expectText(STATES_ADMIN, amazon.title);
    expectText(STATES_ADMIN, amazon.description('09-11 10:05'));
  });

  it('Shopify：标题照 K20 补充小样；说明的完整版原型没画，照 PRD G4 正文接「；已批准的退款、改地址、取消排队，恢复后按顺序执行」', () => {
    const shopify = CHANNEL_ALERT_COPY.shopify;
    expectText(STATES_ADMIN, shopify.title);
    const clause = '；已批准的退款、改地址、取消排队，恢复后按顺序执行';
    expectIn(PRD, `Shopify 同样接「${clause}」`);
    expect(shopify.description('09-11 10:05')).toBe(
      CHANNEL_ALERT_COPY.amazon
        .description('09-11 10:05')
        .replace('；已批准的退款、取消排队，恢复后按顺序执行', clause),
    );
  });

  it('积加 ERP：标题与说明（待办 23，原型 G4_BANNER_JIJIA）', () => {
    const jijia = CHANNEL_ALERT_COPY.jijia;
    expectText(STATES_ADMIN, jijia.title);
    expectText(STATES_ADMIN, jijia.description('09-11 10:05'));
  });

  it('17TRACK：标题与说明（待办 17，原型 G4_BANNER_TRACK 画在 K7；G4 正文写了这一条，GlobalStates 没画）', () => {
    const track17 = CHANNEL_ALERT_COPY.track17;
    expectText(STATES_ADMIN, track17.title);
    expectText(STATES_ADMIN, track17.description('09-11 10:05'));
  });

  it('163 企业邮箱只有发信异常：标题与说明（K7 补充小样与 G4 小样，协调者 2026-12-05）', () => {
    const qiye = SEND_ONLY_ALERT_COPY.qiye163;
    for (const html of [GLOBAL_STATES, STATES_ADMIN]) {
      expectText(html, qiye.title);
      expectText(html, qiye.description('09-11 10:05'));
    }
  });

  it('Gmail 只有发信异常：同一写法，标题照 PRD G4 正文「Gmail 发信中断，回复暂存待发队列」', () => {
    const gmail = SEND_ONLY_ALERT_COPY.gmail;
    expectIn(PRD, `标题「${gmail.title}」`);
    expect(gmail.description('09-11 10:05')).toBe(
      SEND_ONLY_ALERT_COPY.qiye163.description('09-11 10:05'),
    );
  });

  it('按接口的 sendOnly 选写法：只有发信异常写「发信中断」，否则原来那条；订单渠道不看 sendOnly', () => {
    const since = '2026-09-11T02:05:00.000Z';
    expect(channelAlertCopy({ kind: 'qiye163', targets: ['a@x.com'], since, sendOnly: true })).toBe(
      SEND_ONLY_ALERT_COPY.qiye163,
    );
    expect(channelAlertCopy({ kind: 'gmail', targets: ['a@x.com'], since, sendOnly: true })).toBe(
      SEND_ONLY_ALERT_COPY.gmail,
    );
    expect(channelAlertCopy({ kind: 'qiye163', targets: ['a@x.com'], since })).toBe(
      CHANNEL_ALERT_COPY.qiye163,
    );
    expect(channelAlertCopy({ kind: 'amazon', targets: ['Forcome Auto'], since })).toBe(
      CHANNEL_ALERT_COPY.amazon,
    );
  });

  it('管理员看到的「查看渠道状态」', () => {
    expectText(STATES_ADMIN, VIEW_CHANNEL_STATUS);
  });
});
