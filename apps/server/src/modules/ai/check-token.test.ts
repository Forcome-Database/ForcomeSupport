import { randomBytes } from 'node:crypto';
import { REPLY_CHECK_TOKEN_TTL_MS, type ReplyCheckItemResult } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { CheckTokenSigner, normalizeReplyBody, type CheckBinding } from './check-token';

/*
 * 检查凭证（规格 3.8 S-15、N-S4，Testing「发信」：凭证与正文哈希不一致拒绝；凭证绑定的工单、渠道、店铺、成员与请求不符拒绝；
 * 合并期待办 10）。经接口的拒绝（400「请重新检查」）见 reply-send.int.test.ts，这里逐项核对签发与核对本身。
 */

const NOW = new Date('2026-09-11T10:20:00+08:00');
const binding: CheckBinding = {
  rulesVersion: 'rules-1',
  ticketId: '0b8f2f4e-8a55-4c55-9d1e-2b0c58d7f001',
  channel: 'amazon',
  storeId: '0b8f2f4e-8a55-4c55-9d1e-2b0c58d7f002',
  memberId: '0b8f2f4e-8a55-4c55-9d1e-2b0c58d7f003',
  body: 'Hi James,\nWe will send a replacement today.',
};
const items: ReplyCheckItemResult[] = [
  {
    item: 'policy',
    status: 'suspicious',
    findings: [{ excerpt: 'We will send a replacement today.', reason: '超出补发标准' }],
  },
  { item: 'facts', status: 'passed', findings: [] },
  { item: 'channel', status: 'passed', findings: [] },
];

describe('检查凭证', () => {
  const signer = new CheckTokenSigner(randomBytes(32));
  const { token, expiresAt } = signer.sign(binding, { items, modelAvailable: true }, NOW);

  it('签发后原样核对通过，带出逐项结果与可疑句；10 分钟到期', () => {
    expect(expiresAt.getTime() - NOW.getTime()).toBe(REPLY_CHECK_TOKEN_TTL_MS);
    const verified = signer.verify(token, binding, NOW);
    expect(verified).toMatchObject({
      ok: true,
      claims: {
        r: [
          ['policy', 'suspicious'],
          ['facts', 'passed'],
          ['channel', 'passed'],
        ],
        x: ['We will send a replacement today.'],
        a: true,
      },
    });
  });

  it('正文只差空白（换行写法、行尾空白、首尾空白）算同一段；改了字就不一致', () => {
    const spaced = { ...binding, body: '  Hi James,  \r\nWe will send a replacement today.\n\n' };
    expect(normalizeReplyBody(spaced.body)).toBe(binding.body);
    expect(signer.verify(token, spaced, NOW).ok).toBe(true);
    expect(
      signer.verify(token, { ...binding, body: `${binding.body} And a refund.` }, NOW),
    ).toEqual({ ok: false, problem: 'body' });
  });

  it('插入的图片与链接一起绑定：换图、改链接、调先后都算改过内容（合并期待办 12）', () => {
    const image = '0b8f2f4e-8a55-4c55-9d1e-2b0c58d7f0a1';
    const other = '0b8f2f4e-8a55-4c55-9d1e-2b0c58d7f0a2';
    const link = { url: 'https://forcome.com/support/v2-filter', text: 'V2 filter care guide' };
    const withInserts = { ...binding, assetIds: [image, other], links: [link] };
    const signed = signer.sign(withInserts, { items, modelAvailable: true }, NOW).token;
    expect(signer.verify(signed, withInserts, NOW).ok).toBe(true);
    expect(signer.verify(signed, binding, NOW)).toEqual({ ok: false, problem: 'body' });
    expect(signer.verify(signed, { ...withInserts, assetIds: [other, image] }, NOW)).toEqual({
      ok: false,
      problem: 'body',
    });
    expect(
      signer.verify(signed, { ...withInserts, links: [{ ...link, url: `${link.url}-2` }] }, NOW),
    ).toEqual({ ok: false, problem: 'body' });
    // 没有插入的，空数组与不带一样（第 10 张签的凭证照常核对）
    expect(signer.verify(token, { ...binding, assetIds: [], links: [] }, NOW).ok).toBe(true);
  });

  it('绑定的工单、渠道、店铺、成员、规则版本与请求不符的拒绝', () => {
    const other = '0b8f2f4e-8a55-4c55-9d1e-2b0c58d7f0ff';
    expect(signer.verify(token, { ...binding, ticketId: other }, NOW)).toEqual({
      ok: false,
      problem: 'ticket',
    });
    expect(signer.verify(token, { ...binding, channel: 'email' }, NOW)).toEqual({
      ok: false,
      problem: 'channel',
    });
    expect(signer.verify(token, { ...binding, storeId: other }, NOW)).toEqual({
      ok: false,
      problem: 'store',
    });
    expect(signer.verify(token, { ...binding, memberId: other }, NOW)).toEqual({
      ok: false,
      problem: 'member',
    });
    expect(signer.verify(token, { ...binding, rulesVersion: 'rules-2' }, NOW)).toEqual({
      ok: false,
      problem: 'rules_version',
    });
  });

  it('过期、篡改内容、换了密钥的拒绝', () => {
    expect(signer.verify(token, binding, expiresAt)).toEqual({ ok: false, problem: 'expired' });
    const [payload, signature] = token.split('.') as [string, string];
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      r: [string, string][];
    };
    claims.r = claims.r.map(([item]) => [item, 'passed']);
    const forged = `${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${signature}`;
    expect(signer.verify(forged, binding, NOW)).toEqual({ ok: false, problem: 'signature' });
    expect(new CheckTokenSigner(randomBytes(32)).verify(token, binding, NOW)).toEqual({
      ok: false,
      problem: 'signature',
    });
    expect(signer.verify('garbage', binding, NOW)).toEqual({ ok: false, problem: 'malformed' });
  });
});
