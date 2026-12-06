import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  REPLY_CHECK_TOKEN_TTL_MS,
  replyCheckItemSchema,
  replyCheckStatusSchema,
  ticketChannelSchema,
  type ReplyCheckItemResult,
  type TicketChannel,
} from '@forcome/contracts';
import { z } from 'zod';

/*
 * 检查凭证（规格 3.8 S-15、N-S4，口径 #69；ADR 0014 第四批修订「草稿与发送凭证」，合并期待办 10 落地）：服务端签名的令牌，
 * 不落库。含正文哈希、逐项检查结果、工单 id、渠道、店铺、成员 id、检查规则版本与到期时刻（10 分钟）。发送时逐项核对：签名、
 * 没过期、规则版本仍是现在的、工单 / 渠道 / 店铺 / 成员与这次请求一致、正文规范化后的哈希一致——任一不符拒绝（400「请重新检查」）。
 * 凭证里的结果决定能不能发：规则项不通过不能发；模型项可疑、模型不可用时要坐席勾选的项都勾了才能发（勾选记审计，带凭证里的可疑句）。
 * 签名用 HMAC-SHA256，密钥在 api 进程启动时随机生成、只在内存（只有一个 api 进程，ADR 0013）：不新增环境变量；进程重启后
 * 之前的凭证一律失效，坐席重新检查即可（凭证本来只有 10 分钟）。
 */

/**
 * 正文的规范化（哈希前）：换行统一成 \n、每行去掉行尾空白、整体去掉首尾空白。只改空白，不改内容——改了一个字也算改过正文
 */
export function normalizeReplyBody(body: string): string {
  return body
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim();
}

export function replyBodyHash(body: string): string {
  return createHash('sha256').update(normalizeReplyBody(body), 'utf8').digest('hex');
}

/** 凭证里的内容（键名短一些，令牌不至于太长） */
const claimsSchema = z.object({
  /** 检查规则版本 */
  v: z.string(),
  /** 工单 id、渠道、店铺 id、成员 id */
  t: z.uuid(),
  c: ticketChannelSchema,
  s: z.uuid(),
  m: z.uuid(),
  /** 正文规范化后的 sha256 */
  h: z.string(),
  /** 逐项结果：项 → 状态 */
  r: z.array(z.tuple([replyCheckItemSchema, replyCheckStatusSchema])),
  /** 模型项标出的可疑句（勾选「已核对」记审计时带上） */
  x: z.array(z.string()),
  /** 模型项检查有没有返回 */
  a: z.boolean(),
  /** 到期时刻（毫秒） */
  e: z.number(),
});
export type CheckTokenClaims = z.infer<typeof claimsSchema>;

/** 凭证绑定的对象（签发与核对时都按它） */
export interface CheckBinding {
  readonly rulesVersion: string;
  readonly ticketId: string;
  readonly channel: TicketChannel;
  readonly storeId: string;
  readonly memberId: string;
  readonly body: string;
}

/** 核对不过的原因（日志与测试用；接口一律回「请重新检查」） */
export type CheckTokenProblem =
  | 'malformed'
  | 'signature'
  | 'expired'
  | 'rules_version'
  | 'ticket'
  | 'channel'
  | 'store'
  | 'member'
  | 'body';

const base64url = (data: Buffer | string) => Buffer.from(data).toString('base64url');

export class CheckTokenSigner {
  readonly #key: Buffer;

  constructor(key: Buffer) {
    if (key.length < 32) throw new Error('检查凭证的签名密钥至少 32 字节');
    this.#key = key;
  }

  #mac(payload: string): Buffer {
    return createHmac('sha256', this.#key).update(payload).digest();
  }

  /** 签发：绑定的对象、逐项结果与此刻（到期 = 此刻 + 10 分钟） */
  sign(
    binding: CheckBinding,
    result: {
      readonly items: readonly ReplyCheckItemResult[];
      readonly modelAvailable: boolean;
    },
    now: Date,
  ): { readonly token: string; readonly expiresAt: Date } {
    const expiresAt = new Date(now.getTime() + REPLY_CHECK_TOKEN_TTL_MS);
    const claims: CheckTokenClaims = {
      v: binding.rulesVersion,
      t: binding.ticketId,
      c: binding.channel,
      s: binding.storeId,
      m: binding.memberId,
      h: replyBodyHash(binding.body),
      r: result.items.map((item) => [item.item, item.status]),
      x: result.items
        .filter((item) => item.status === 'suspicious')
        .flatMap((item) => item.findings.map((f) => f.excerpt.slice(0, 300)))
        .slice(0, 20),
      a: result.modelAvailable,
      e: expiresAt.getTime(),
    };
    const payload = base64url(JSON.stringify(claims));
    return { token: `${payload}.${base64url(this.#mac(payload))}`, expiresAt };
  }

  /** 核对：通过返回凭证内容，不过返回原因 */
  verify(
    token: string,
    binding: CheckBinding,
    now: Date,
  ):
    | { readonly ok: true; readonly claims: CheckTokenClaims }
    | { readonly ok: false; readonly problem: CheckTokenProblem } {
    const [payload, signature, ...rest] = token.split('.');
    if (!payload || !signature || rest.length > 0) return { ok: false, problem: 'malformed' };
    const expected = this.#mac(payload);
    const given = Buffer.from(signature, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return { ok: false, problem: 'signature' };
    }
    let claims: CheckTokenClaims;
    try {
      claims = claimsSchema.parse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
    } catch {
      return { ok: false, problem: 'malformed' };
    }
    if (claims.e <= now.getTime()) return { ok: false, problem: 'expired' };
    if (claims.v !== binding.rulesVersion) return { ok: false, problem: 'rules_version' };
    if (claims.t !== binding.ticketId) return { ok: false, problem: 'ticket' };
    if (claims.c !== binding.channel) return { ok: false, problem: 'channel' };
    if (claims.s !== binding.storeId) return { ok: false, problem: 'store' };
    if (claims.m !== binding.memberId) return { ok: false, problem: 'member' };
    if (claims.h !== replyBodyHash(binding.body)) return { ok: false, problem: 'body' };
    return { ok: true, claims };
  }
}
