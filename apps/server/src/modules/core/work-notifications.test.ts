import { NOTIFICATION_PANEL_OPEN_PATH } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { workNotificationCard, type WorkNotificationItem } from './work-notifications';

/*
 * 钉钉工作通知的内容（PRD 11.4「钉钉工作通知」：卡片消息，标题行下逐条列出，底部「打开」，D-29 ③；ADR 0010「钉钉通知」：
 * 带对象编号与时间，同一人 5 分钟内合并）。时间按北京时间写「月-日 时:分」。第一期是文本消息，待办 05 升级成卡片。
 */

const gmailDown: WorkNotificationItem = {
  title: 'Gmail 连接异常',
  body: 'support@forcome.mx 连续 3 次失败，来信暂存',
  objectLabel: 'P18 · Gmail',
  createdAt: new Date('2026-09-11T10:05:00+08:00'),
  openUrl: '/open?type=channel_disconnected&objectType=channel&objectId=gmail',
};
const unassigned: WorkNotificationItem = {
  title: '未归属店铺来信',
  body: 'Tom Harris · Where is my order?',
  objectLabel: 'P04 · 未归属店铺',
  createdAt: new Date('2026-09-11T10:07:00+08:00'),
  openUrl: '/open?type=unassigned_mail&objectType=message&objectId=tom',
};

/** 卡片正文的各行（钉钉 markdown 的换行写成「两个空格 + \n + 两个空格」） */
const lines = (markdown: string) => markdown.split('  \n  ');

describe('工作通知的卡片', () => {
  it('一条：标题行、说明、对象与时间三行；「打开」进该对象', () => {
    const card = workNotificationCard([gmailDown]);
    expect(card.title).toBe('【Forcome Support】Gmail 连接异常');
    expect(lines(card.markdown)).toEqual([
      '【Forcome Support】Gmail 连接异常',
      'support@forcome.mx 连续 3 次失败，来信暂存',
      'P18 · Gmail · 09-11 10:05',
    ]);
    expect(card.open).toBe(gmailDown.openUrl);
  });

  it('同一人 5 分钟内的几条合成一条：条数，之后每条一行带对象与时间；「打开」进主应用并展开铃铛面板', () => {
    const card = workNotificationCard([gmailDown, unassigned]);
    expect(card.title).toBe('【Forcome Support】2 条新通知');
    expect(lines(card.markdown)).toEqual([
      '【Forcome Support】2 条新通知',
      '· Gmail 连接异常：support@forcome.mx 连续 3 次失败，来信暂存（P18 · Gmail · 09-11 10:05）',
      '· 未归属店铺来信：Tom Harris · Where is my order?（P04 · 未归属店铺 · 09-11 10:07）',
    ]);
    expect(card.open).toBe(NOTIFICATION_PANEL_OPEN_PATH);
  });

  it('没有说明的不写说明', () => {
    expect(lines(workNotificationCard([{ ...gmailDown, body: '' }]).markdown)).toEqual([
      '【Forcome Support】Gmail 连接异常',
      'P18 · Gmail · 09-11 10:05',
    ]);
  });

  it('没有落点的（只发钉钉、收件人不用主应用）不带「打开」', () => {
    expect(workNotificationCard([{ ...gmailDown, openUrl: null }]).open).toBeNull();
    expect(
      workNotificationCard([
        { ...gmailDown, openUrl: null },
        { ...unassigned, openUrl: null },
      ]).open,
    ).toBeNull();
  });

  it('超出钉钉的长度上限时截掉后面的，末行写还有几条（正文不超过 1000 字、整条消息不超过 2048 字节）', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      ...unassigned,
      body: `第 ${i + 1} 封：${'很长的主题'.repeat(6)}`,
    }));
    const card = workNotificationCard(many);
    expect(card.markdown.length).toBeLessThanOrEqual(1000);
    // 留给「打开」链接（钉钉上限 500 字符）与消息外壳的余量
    expect(
      Buffer.byteLength(card.markdown, 'utf8') + Buffer.byteLength(card.title, 'utf8') + 500 + 160,
    ).toBeLessThanOrEqual(2048);
    const shownLines = lines(card.markdown);
    expect(shownLines[0]).toBe('【Forcome Support】40 条新通知');
    const shown = shownLines.filter((line) => line.startsWith('· 未归属店铺来信')).length;
    expect(shown).toBeGreaterThan(0);
    expect(shownLines.at(-1)).toBe(`· 另有 ${40 - shown} 条，请在系统里查看`);
  });
});
