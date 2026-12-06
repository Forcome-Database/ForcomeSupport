import { describe, expect, it } from 'vitest';
import {
  mailboxError,
  normalizeStoreInput,
  orderBackfillSummary,
  orderQueueStatus,
  storeInputErrors,
  SYNC_DELAY_MS,
  syncConnectionStatus,
  worstConnectionStatus,
  mailboxTestFailureMessage,
  type StoreInput,
  type StoreMailboxInput,
} from './channel';

/** Gmail 的一行进线邮箱 */
const gmail = (address: string): StoreMailboxInput => ({ address, provider: 'gmail' });

// 店铺抽屉（PRD P18「校验」、K8、AC-ST-01）：逐项校验，错误写在字段下方；店铺名重复、进线邮箱与其他店铺重复
// 要查库，由 channel 模块在保存时补上，这里只管表单本身能判断的部分
const valid: StoreInput = {
  name: 'forcome.ca',
  platform: 'shopify',
  sites: ['CA'],
  defaultSite: 'CA',
  mailboxes: [gmail('support@forcome.ca')],
  platformId: 'forcome-ca.myshopify.com',
};

describe('店铺输入的字段级校验（K8）', () => {
  it('填写完整时没有错误', () => {
    expect(storeInputErrors(valid)).toEqual({});
  });

  it('平台标识为空：按平台写出该填什么（AC-ST-01）', () => {
    expect(storeInputErrors({ ...valid, platformId: '  ' })).toEqual({
      platformId: '请填写店铺域名',
    });
    expect(storeInputErrors({ ...valid, platform: 'amazon', platformId: '' })).toEqual({
      platformId: '请填写卖家 ID',
    });
    expect(storeInputErrors({ ...valid, platform: null, platformId: '' })).toEqual({
      platform: '请选择平台',
      platformId: '请填写平台标识',
    });
  });

  it('进线邮箱逐个校验格式，错误落在对应的那一个上', () => {
    expect(
      storeInputErrors({
        ...valid,
        mailboxes: [gmail('support@forcome.ca'), gmail('info@forcome')],
      }),
    ).toEqual({ 'mailboxes.1': '邮箱格式不正确，例如 info@forcome.mx' });
  });

  it('同一个店铺里重复填写的邮箱（不分大小写）指出是哪一个', () => {
    expect(
      storeInputErrors({
        ...valid,
        mailboxes: [gmail('support@forcome.ca'), gmail(' Support@Forcome.CA ')],
      }),
    ).toEqual({ 'mailboxes.1': 'support@forcome.ca 已经填过' });
  });

  it('其余必填项为空时各自报错，一次列全', () => {
    expect(
      storeInputErrors({
        name: ' ',
        platform: null,
        sites: [],
        defaultSite: null,
        mailboxes: [],
        platformId: '',
      }),
    ).toEqual({
      name: '请填写店铺名',
      platform: '请选择平台',
      sites: '请选择站点',
      defaultSite: '请选择默认站点',
      mailboxes: '至少填写一个进线邮箱',
      platformId: '请填写平台标识',
    });
  });

  it('默认站点必须是所选站点之一', () => {
    expect(storeInputErrors({ ...valid, sites: ['US'], defaultSite: 'MX' })).toEqual({
      defaultSite: '请选择默认站点',
    });
  });
});

describe('163 企业邮箱的行（D-28，PRD P18「校验」）', () => {
  const qiye = (fields: Partial<StoreMailboxInput>): StoreMailboxInput => ({
    address: 'amz-auto@forcome.com',
    provider: 'qiye163',
    imapHost: 'imap.qiye.163.com',
    imapPort: 993,
    ...fields,
  });

  it('服务器与端口填对时没有错误；授权码有没有保存要查库，表单这里不报', () => {
    expect(storeInputErrors({ ...valid, mailboxes: [qiye({})] })).toEqual({});
  });

  it('IMAP 服务器必填、端口为 1–65535 的整数，错误写在该行的字段上', () => {
    expect(
      storeInputErrors({
        ...valid,
        mailboxes: [gmail('support@forcome.ca'), qiye({ imapHost: ' ', imapPort: '99999' })],
      }),
    ).toEqual({
      'mailboxes.1.imapHost': '请填写 IMAP 服务器',
      'mailboxes.1.imapPort': '端口为 1–65535 的整数',
    });
    for (const port of ['', '9x', 0, 1.5, null]) {
      expect(storeInputErrors({ ...valid, mailboxes: [qiye({ imapPort: port })] })).toEqual({
        'mailboxes.0.imapPort': '端口为 1–65535 的整数',
      });
    }
  });

  it('规范化：服务器去空白转小写、端口文字转数字、授权码去首尾空白（空的当没填）；Gmail 的行丢掉服务器与授权码', () => {
    const [qiyeRow, gmailRow] = normalizeStoreInput({
      ...valid,
      mailboxes: [
        qiye({
          address: ' AMZ-Auto@Forcome.com ',
          imapHost: ' IMAPHZ.qiye.163.com ',
          imapPort: ' 993 ',
          authCode: ' abc123 ',
        }),
        {
          address: 'x@forcome.ca',
          provider: 'gmail',
          imapHost: 'h',
          imapPort: 1,
          authCode: 'secret',
        },
      ],
    }).mailboxes;
    expect(qiyeRow).toEqual({
      address: 'amz-auto@forcome.com',
      provider: 'qiye163',
      imapHost: 'imaphz.qiye.163.com',
      imapPort: 993,
      // SMTP 没传（第一期的客户端）按 IMAP 服务器推出，端口 465（K8 完整版，待办 09）
      smtpHost: 'smtphz.qiye.163.com',
      smtpPort: 465,
      authCode: 'abc123',
    });
    expect(gmailRow).toEqual({
      address: 'x@forcome.ca',
      provider: 'gmail',
      imapHost: null,
      imapPort: null,
      smtpHost: null,
      smtpPort: null,
    });
    expect(
      normalizeStoreInput({ ...valid, mailboxes: [qiye({ authCode: '  ' })] }).mailboxes[0],
    ).not.toHaveProperty('authCode');
  });

  it('按行测试连接的行内结果照原型 QIYE_ROW_TESTS_FULL：分 IMAP、SMTP 两行，失败写明是哪种协议（连不上与超时同一种写法）', () => {
    expect(mailboxTestFailureMessage('imap', 'auth_failed', 'imap.qiye.163.com', 993)).toBe(
      'IMAP 登录失败：请检查客户端授权码，以及网易企业邮箱是否开启 IMAP 与客户端登录',
    );
    expect(mailboxTestFailureMessage('imap', 'timeout', 'imap.qiye.163.com', 993)).toBe(
      '连不上 imap.qiye.163.com:993：请检查 IMAP 服务器与端口',
    );
    expect(mailboxTestFailureMessage('imap', 'no_sent_folder', 'h', 1)).toBe(
      '找不到「已发送」文件夹：请在网易企业邮箱里确认有「已发送」',
    );
    expect(mailboxTestFailureMessage('smtp', 'auth_failed', 'smtp.qiye.163.com', 465)).toBe(
      'SMTP 登录失败：请检查客户端授权码，以及网易企业邮箱是否开启 SMTP',
    );
    expect(mailboxTestFailureMessage('smtp', 'unreachable', 'smtp.qiye.163.com', 465)).toBe(
      '连不上 smtp.qiye.163.com:465：请检查 SMTP 服务器与端口',
    );
    expect(mailboxTestFailureMessage('smtp', 'login_denied_ip', 'smtp.qiye.163.com', 465)).toBe(
      'SMTP 登录被拒：网易企业邮箱限制了登录 IP，请管理员在网易后台放行本系统服务器的出口 IP',
    );
  });
});

describe('单个进线邮箱的就地检查（抽屉按回车加入前）', () => {
  it('格式不对、或与前面已填的重复（不分大小写）时给出错误，没问题为 null', () => {
    expect(mailboxError('info@forcome', [])).toBe('邮箱格式不正确，例如 info@forcome.mx');
    expect(mailboxError(' Ventas@Forcome.MX ', ['ventas@forcome.mx'])).toBe(
      'ventas@forcome.mx 已经填过',
    );
    expect(mailboxError('help+mx@forcome.mx', ['ventas@forcome.mx'])).toBeNull();
  });
});

describe('店铺输入的规范化', () => {
  it('去掉首尾空白，进线邮箱转小写，站点按 US · CA · MX 排序去重', () => {
    expect(
      normalizeStoreInput({
        ...valid,
        name: '  forcome.ca ',
        sites: ['MX', 'US', 'MX'],
        defaultSite: 'US',
        mailboxes: [gmail(' Support@Forcome.CA '), gmail('Ventas@forcome.ca')],
        platformId: ' forcome-ca.myshopify.com ',
      }),
    ).toEqual({
      ...valid,
      name: 'forcome.ca',
      sites: ['US', 'MX'],
      defaultSite: 'US',
      mailboxes: [
        {
          address: 'support@forcome.ca',
          provider: 'gmail',
          imapHost: null,
          imapPort: null,
          smtpHost: null,
          smtpPort: null,
        },
        {
          address: 'ventas@forcome.ca',
          provider: 'gmail',
          imapHost: null,
          imapPort: null,
          smtpHost: null,
          smtpPort: null,
        },
      ],
      platformId: 'forcome-ca.myshopify.com',
    });
  });
});

describe('渠道卡显示最差的连接状态（PRD 6.9）', () => {
  it('连接异常 > 未连接 > 同步延迟 > 已连接；没有连接时为未连接', () => {
    expect(worstConnectionStatus(['connected', 'delayed'])).toBe('delayed');
    expect(worstConnectionStatus(['delayed', 'not_connected', 'connected'])).toBe('not_connected');
    expect(worstConnectionStatus(['not_connected', 'error'])).toBe('error');
    expect(worstConnectionStatus(['connected', 'connected'])).toBe('connected');
    expect(worstConnectionStatus([])).toBe('not_connected');
  });
});

describe('按同步记录算连接状态（PRD 6.9：钉钉超过 2 小时未同步为同步延迟，连续 3 次失败为连接异常）', () => {
  const now = new Date('2026-09-11T10:20:00+08:00');
  const at = (time: string) => new Date(`2026-09-11T${time}:00+08:00`);

  it('最近一次成功在阈值以内为已连接，超过阈值为同步延迟', () => {
    const delay = SYNC_DELAY_MS.dingtalk;
    expect(
      syncConnectionStatus({ lastSuccessAt: at('08:20'), consecutiveFailures: 0 }, delay, now),
    ).toBe('connected');
    expect(
      syncConnectionStatus({ lastSuccessAt: at('08:19'), consecutiveFailures: 2 }, delay, now),
    ).toBe('delayed');
    expect(SYNC_DELAY_MS.gmail).toBe(10 * 60_000);
  });

  it('连续 3 次失败为连接异常（不论最近一次成功是什么时候）；从没成功过为未连接', () => {
    const delay = SYNC_DELAY_MS.dingtalk;
    expect(
      syncConnectionStatus({ lastSuccessAt: at('10:00'), consecutiveFailures: 3 }, delay, now),
    ).toBe('error');
    expect(syncConnectionStatus({ lastSuccessAt: null, consecutiveFailures: 1 }, delay, now)).toBe(
      'not_connected',
    );
    expect(syncConnectionStatus({ lastSuccessAt: null, consecutiveFailures: 3 }, delay, now)).toBe(
      'error',
    );
  });
});

describe('订单通知队列（SQS）的状态（待办 12，协调者 2026-10-06 决定 Q7）', () => {
  it('没配置为未连接；连续 3 次拉取失败为拉取失败；等待拉取的达到 10 条为积压；否则正常', () => {
    expect(orderQueueStatus({ configured: false, consecutiveFailures: 5, backlog: 40 })).toEqual({
      status: 'not_connected',
      backlog: null,
    });
    expect(orderQueueStatus({ configured: true, consecutiveFailures: 0, backlog: null })).toEqual({
      status: 'normal',
      backlog: null,
    });
    expect(orderQueueStatus({ configured: true, consecutiveFailures: 2, backlog: 9 })).toEqual({
      status: 'normal',
      backlog: 9,
    });
    expect(orderQueueStatus({ configured: true, consecutiveFailures: 0, backlog: 10 })).toEqual({
      status: 'backlog',
      backlog: 10,
    });
    expect(orderQueueStatus({ configured: true, consecutiveFailures: 3, backlog: 12 })).toEqual({
      status: 'failed',
      backlog: 12,
    });
  });
});

describe('渠道卡的订单回补行（待办 13，协调者 2026-10-06 决定 Q2）', () => {
  const done = { windowDays: 90, historyLimited: false, orders: 120, completed: true };
  const running = { windowDays: 90, historyLimited: false, orders: 35, completed: false };
  const shopify60 = { windowDays: 60, historyLimited: true, orders: 8, completed: true };

  it('只汇总连接上的店铺：都未连接（或没有店铺）时没有回补行', () => {
    expect(orderBackfillSummary([])).toBeNull();
    expect(orderBackfillSummary([{ status: 'not_connected', backfill: done }])).toBeNull();
  });

  it('有进行中的写进行中（已回补笔数为各店铺合计）；否则有未开始的写未开始；全部完成才写已完成', () => {
    expect(
      orderBackfillSummary([
        { status: 'connected', backfill: done },
        { status: 'delayed', backfill: running },
        { status: 'connected', backfill: null },
      ]),
    ).toEqual({ days: 90, state: 'running', orders: 155, historyLimited: false });
    // 上线后新加的店铺还没回补：回到未开始，提示管理员再执行一次
    expect(
      orderBackfillSummary([
        { status: 'connected', backfill: done },
        { status: 'connected', backfill: null },
      ]),
    ).toEqual({ days: 90, state: 'not_started', orders: 120, historyLimited: false });
    expect(orderBackfillSummary([{ status: 'connected', backfill: null }])).toEqual({
      days: 90,
      state: 'not_started',
      orders: 0,
      historyLimited: false,
    });
    expect(
      orderBackfillSummary([
        { status: 'connected', backfill: done },
        { status: 'error', backfill: done },
      ]),
    ).toEqual({ days: 90, state: 'completed', orders: 240, historyLimited: false });
  });

  it('未连接的店铺不计：它没回补也不影响已完成', () => {
    expect(
      orderBackfillSummary([
        { status: 'connected', backfill: done },
        { status: 'not_connected', backfill: null },
        { status: 'not_connected', backfill: running },
      ]),
    ).toEqual({ days: 90, state: 'completed', orders: 120, historyLimited: false });
  });

  it('天数取各店铺回补窗口中最短的；有店铺没开通 read_all_orders 时注明', () => {
    expect(
      orderBackfillSummary([
        { status: 'connected', backfill: done },
        { status: 'connected', backfill: shopify60 },
      ]),
    ).toEqual({ days: 60, state: 'completed', orders: 128, historyLimited: true });
    expect(
      orderBackfillSummary([
        { status: 'connected', backfill: { ...shopify60, completed: false } },
        { status: 'not_connected', backfill: null },
      ]),
    ).toEqual({ days: 60, state: 'running', orders: 8, historyLimited: true });
  });
});
