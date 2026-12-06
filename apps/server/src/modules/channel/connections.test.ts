import { describe, expect, it } from 'vitest';
import { channelAlerts, type ConnectionSnapshot, type GlobalConnectionSource } from './connections';
import type { MailboxHealth } from './mailbox-health';

/*
 * 全站横幅（G4）里邮箱那一条的 sendOnly（待办 09 验收返工，协调者 2026-12-05，PRD G4）：收、发各记连续失败，
 * 同一服务商的异常邮箱全都只是发信坏了才带 sendOnly（横幅写「发信中断，回复暂存待发队列」）；有一个收信坏了就出原来那条
 * 「连接中断，来信暂存队列」。时刻取最早的一串连续失败（只有发信坏了的取发信那一串）
 */

const now = new Date('2026-09-11T03:30:00Z');
const at = (iso: string) => new Date(iso);

function mailbox(address: string, health: Partial<MailboxHealth> = {}): MailboxHealth {
  return {
    address,
    provider: 'qiye163',
    lastSuccessAt: at('2026-09-11T03:20:00Z'),
    consecutiveFailures: 0,
    failingSince: null,
    sendFailures: 0,
    sendFailingSince: null,
    ...health,
  };
}

function snapshot(...healths: MailboxHealth[]): ConnectionSnapshot {
  return {
    now,
    mailboxes: new Map(healths.map((health) => [health.address, health])),
    orders: { shopify: new Map(), amazon: new Map() },
    orderQueue: { status: 'not_connected', backlog: null },
    backfills: new Map(),
  };
}

/** 积加、17TRACK 连接正常（这两条横幅另测，见 action-polls.int.test.ts（待办 23）、order-tracking.int.test.ts（第 17 张）） */
const globalOk: GlobalConnectionSource = {
  mode: 'fake',
  configured: true,
  status: 'connected',
  lastSuccessAt: at('2026-09-11T03:20:00Z'),
  failingSince: null,
  failures: 0,
  quota: null,
};
const globalsOk = { jijia: globalOk, track17: globalOk };

/** 收信一侧连续 3 次（10:05 起，北京时间） */
const receiveDown = { consecutiveFailures: 3, failingSince: at('2026-09-11T02:05:00Z') };
/** 发信一侧连续 3 次 */
const sendDown = (since: string) => ({ sendFailures: 3, sendFailingSince: at(since) });

describe('G4 横幅：邮箱只有发信异常（sendOnly）', () => {
  it('只有收信坏：原来那条，不带 sendOnly，时刻取收信那一串', () => {
    const alerts = channelAlerts(
      [],
      snapshot(mailbox('amz-auto@forcome.com', receiveDown)),
      globalsOk,
    );
    expect(alerts).toEqual([
      { kind: 'qiye163', targets: ['amz-auto@forcome.com'], since: '2026-09-11T02:05:00.000Z' },
    ]);
  });

  it('只有发信坏：带 sendOnly，时刻取发信那一串', () => {
    const alerts = channelAlerts(
      [],
      snapshot(mailbox('amz-auto@forcome.com', sendDown('2026-09-11T02:05:00Z'))),
      globalsOk,
    );
    expect(alerts).toEqual([
      {
        kind: 'qiye163',
        targets: ['amz-auto@forcome.com'],
        since: '2026-09-11T02:05:00.000Z',
        sendOnly: true,
      },
    ]);
  });

  it('两个邮箱一收一发：出原来那条（不带 sendOnly），列出两个邮箱，时刻取最早的一串', () => {
    const alerts = channelAlerts(
      [],
      snapshot(
        mailbox('amz-auto@forcome.com', sendDown('2026-09-11T01:40:00Z')),
        mailbox('care@forcome.com', receiveDown),
      ),
      globalsOk,
    );
    expect(alerts).toEqual([
      {
        kind: 'qiye163',
        targets: ['amz-auto@forcome.com', 'care@forcome.com'],
        since: '2026-09-11T01:40:00.000Z',
      },
    ]);
  });

  it('两个服务商各算各的：Gmail 只有发信坏带 sendOnly，163 企业邮箱收信坏不带', () => {
    const alerts = channelAlerts(
      [],
      snapshot(
        mailbox('support@forcome.mx', {
          provider: 'gmail',
          ...sendDown('2026-09-11T02:05:00Z'),
        }),
        mailbox('amz-auto@forcome.com', receiveDown),
      ),
      globalsOk,
    );
    expect(alerts.map((alert) => [alert.kind, alert.sendOnly ?? false])).toEqual([
      ['gmail', true],
      ['qiye163', false],
    ]);
  });
});

describe('G4 横幅的顺序（第 17 张）', () => {
  /** 连接异常的全局连接（10:05 起连续 3 次失败） */
  const globalDown: GlobalConnectionSource = {
    ...globalOk,
    status: 'error',
    failingSince: at('2026-09-11T02:05:00Z'),
    failures: 3,
  };

  it('Gmail → 163 企业邮箱 → 亚马逊 → Shopify → 积加 → 17TRACK：17TRACK 排最后，写「17TRACK」', () => {
    const alerts = channelAlerts(
      [],
      snapshot(
        mailbox('amz-auto@forcome.com', receiveDown),
        mailbox('support@forcome.mx', { provider: 'gmail', ...receiveDown }),
      ),
      { jijia: globalDown, track17: globalDown },
    );
    expect(alerts).toEqual([
      { kind: 'gmail', targets: ['support@forcome.mx'], since: '2026-09-11T02:05:00.000Z' },
      { kind: 'qiye163', targets: ['amz-auto@forcome.com'], since: '2026-09-11T02:05:00.000Z' },
      { kind: 'jijia', targets: ['积加 ERP'], since: '2026-09-11T02:05:00.000Z' },
      { kind: 'track17', targets: ['17TRACK'], since: '2026-09-11T02:05:00.000Z' },
    ]);
  });

  it('17TRACK 只是同步延迟（不到 3 次）：不出横幅', () => {
    const alerts = channelAlerts([], snapshot(), {
      jijia: globalOk,
      track17: { ...globalOk, status: 'delayed', failures: 2 },
    });
    expect(alerts).toEqual([]);
  });
});
