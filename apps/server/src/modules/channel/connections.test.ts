import { describe, expect, it } from 'vitest';
import { channelAlerts, type ConnectionSnapshot, type JijiaConnectionSource } from './connections';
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

/** 积加连接正常（积加那一条横幅另测，见 action-polls.int.test.ts，待办 23） */
const jijiaOk: JijiaConnectionSource = {
  mode: 'fake',
  configured: true,
  status: 'connected',
  lastSuccessAt: at('2026-09-11T03:20:00Z'),
  failingSince: null,
  failures: 0,
};

/** 收信一侧连续 3 次（10:05 起，北京时间） */
const receiveDown = { consecutiveFailures: 3, failingSince: at('2026-09-11T02:05:00Z') };
/** 发信一侧连续 3 次 */
const sendDown = (since: string) => ({ sendFailures: 3, sendFailingSince: at(since) });

describe('G4 横幅：邮箱只有发信异常（sendOnly）', () => {
  it('只有收信坏：原来那条，不带 sendOnly，时刻取收信那一串', () => {
    const alerts = channelAlerts(
      [],
      snapshot(mailbox('amz-auto@forcome.com', receiveDown)),
      jijiaOk,
    );
    expect(alerts).toEqual([
      { kind: 'qiye163', targets: ['amz-auto@forcome.com'], since: '2026-09-11T02:05:00.000Z' },
    ]);
  });

  it('只有发信坏：带 sendOnly，时刻取发信那一串', () => {
    const alerts = channelAlerts(
      [],
      snapshot(mailbox('amz-auto@forcome.com', sendDown('2026-09-11T02:05:00Z'))),
      jijiaOk,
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
      jijiaOk,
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
      jijiaOk,
    );
    expect(alerts.map((alert) => [alert.kind, alert.sendOnly ?? false])).toEqual([
      ['gmail', true],
      ['qiye163', false],
    ]);
  });
});
