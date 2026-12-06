import { getDemoFixture } from '@forcome/fixtures';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { inArray } from 'drizzle-orm';
import { defineObjectJob, transaction, type AppEnv, type JobContext, type Runtime } from '../core';
import {
  composeDevMail,
  fixtureMailboxProvider,
  gmailClient,
  imapClient,
  imapFolderRoles,
  type IntegrationClients,
} from '../integration';
import { gmailSyncJob } from './gmail-sync';
import { imapSyncJob } from './imap-sync';
import { mailboxSync } from './schema';

/*
 * 开发投信（合并期待办 14；与 AC-P1-14 的验收夹具 dev-acceptance.ts 同一个做法）：Playwright 的截图与演示要的状态要靠真实流程造，
 * 有的要一封示例数据里没有的信——带附件的客户来信（I24 ③ 附件条）、结论性回复之后客户又来信（R-TK-03 重复联系）、
 * 店铺邮箱「已发送」里的系统外回复（坐席在邮箱里直接回的）。开发接口 POST /api/dev/fake-mail 收一封结构化的信，排任务
 * channel.dev_fake_mail；worker 拼出原文（composeDevMail），投进本进程的 Fake 邮箱（按邮箱的服务商：Fake Gmail 或 Fake IMAP）
 * 的收件箱或「已发送」，再给这个邮箱排一次同步——照常经同步、回复识别与归并，和真的收到一样。
 * 只在开启开发登录的非生产环境挂上接口（app.ts）；生产环境用不了 Fake，任务即便排进来也会失败（FakeNotAllowedError）。
 */

/** 开发投信的一封：落在哪个店铺邮箱的哪个文件夹，信本身（附件为 Base64），到达时刻（不给为此刻） */
export const devFakeMailSchema = z
  .object({
    mailbox: z.email(),
    folder: z.enum(['inbox', 'sent']),
    from: z.object({ name: z.string().optional(), address: z.email() }),
    to: z.array(z.email()).min(1),
    subject: z.string().min(1),
    text: z.string(),
    messageId: z.string().regex(/^<[^<>\s]+@[^<>\s]+>$/),
    inReplyTo: z.string().optional(),
    references: z.array(z.string()).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    attachments: z
      .array(
        z.object({
          filename: z.string().min(1),
          contentType: z.string().min(1),
          base64: z.base64(),
        }),
      )
      .max(10)
      .optional(),
    at: z.iso.datetime({ offset: true }).optional(),
  })
  .openapi('DevFakeMail');
export type DevFakeMail = z.infer<typeof devFakeMailSchema>;

/** 投一封开发用的信（只在非生产环境由开发接口排入）：同一邮箱的按排入的先后一封一封投（singleton 按邮箱），不重试 */
export const devFakeMailJob = defineObjectJob(
  'channel.dev_fake_mail',
  devFakeMailSchema,
  (mail) => mail.mailbox.toLowerCase(),
  { retryLimit: 0 },
);

/**
 * 让本进程的 Fake 邮箱接上库里的同步游标（开发测试环境长期运行：worker 重启后 Fake 的历史号从头数，库里却记着上一个进程的游标，
 * 新到的信历史号比游标小、增量同步取不到；Fake IMAP 同理接上 UIDVALIDITY 与 UID）。往 Fake 里投信之前都要先调（ADR 0008 待办 24 修订）
 */
export async function continueFakeCursors(
  clients: IntegrationClients,
  runtime: Runtime,
  mailboxes: readonly string[],
): Promise<void> {
  if (mailboxes.length === 0) return;
  const gmail = clients.fake(gmailClient);
  const imap = clients.fake(imapClient);
  const cursors = await runtime.db
    .select({
      address: mailboxSync.address,
      historyId: mailboxSync.historyId,
      imapCursor: mailboxSync.imapCursor,
    })
    .from(mailboxSync)
    .where(inArray(mailboxSync.address, [...mailboxes]));
  for (const { address, historyId, imapCursor } of cursors) {
    if (historyId) gmail.continueHistoryFrom(address, Number(historyId));
    for (const role of imapFolderRoles) {
      const cursor = imapCursor?.[role];
      if (cursor) imap.continueFrom(address, role, cursor);
    }
  }
}

/** worker：拼出原文、投进 Fake 邮箱的收件箱或「已发送」，再给这个邮箱排一次同步（重启后的 Fake 邮箱没有 watch、不会推送） */
export async function deliverDevFakeMail(
  clients: IntegrationClients,
  payload: DevFakeMail,
  { runtime, logger }: Pick<JobContext, 'runtime' | 'logger'>,
): Promise<void> {
  const mailbox = payload.mailbox.toLowerCase();
  const at = payload.at ? new Date(payload.at) : runtime.clock.now();
  const raw = await composeDevMail({
    from: payload.from,
    to: payload.to,
    subject: payload.subject,
    text: payload.text,
    messageId: payload.messageId,
    ...(payload.inReplyTo ? { inReplyTo: payload.inReplyTo } : {}),
    ...(payload.references ? { references: payload.references } : {}),
    ...(payload.headers ? { headers: payload.headers } : {}),
    attachments: (payload.attachments ?? []).map((a) => ({
      filename: a.filename,
      contentType: a.contentType,
      content: new Uint8Array(Buffer.from(a.base64, 'base64')),
    })),
    date: at,
  });
  await continueFakeCursors(clients, runtime, [mailbox]);
  const qiye = fixtureMailboxProvider(getDemoFixture(), mailbox) === 'qiye163';
  if (qiye) {
    clients.fake(imapClient).deliverRaw(mailbox, raw, at, payload.folder);
  } else {
    clients
      .fake(gmailClient)
      .deliverRaw(mailbox, raw, at, payload.folder === 'sent' ? ['SENT'] : ['INBOX', 'UNREAD']);
  }
  await transaction(runtime, (tx) =>
    tx.enqueue(qiye ? imapSyncJob : gmailSyncJob, { mailbox }, { singletonKey: mailbox }),
  );
  logger.info(
    { mailbox, folder: payload.folder, messageId: payload.messageId },
    '开发投信：已投进 Fake 邮箱，排了同步',
  );
}

const devFakeMailRoute = createRoute({
  method: 'post',
  path: '/api/dev/fake-mail',
  summary:
    '开发投信：排一个任务，由 worker 把这封信投进 Fake 店铺邮箱的收件箱或「已发送」并同步（只在非生产环境开启开发登录时存在）',
  request: {
    body: { content: { 'application/json': { schema: devFakeMailSchema } }, required: true },
  },
  responses: {
    202: {
      description: '已排入（归并成工单、识别成回复要等 worker 同步）',
      content: { 'application/json': { schema: z.object({ queued: z.literal(true) }) } },
    },
  },
});

export function createDevFakeMailRoutes(deps: { runtime: Runtime; appEnv: AppEnv }) {
  const { runtime, appEnv } = deps;
  if (appEnv === 'production') {
    throw new Error('生产环境不能开发投信');
  }
  const routes = new OpenAPIHono();
  routes.openapi(devFakeMailRoute, async (c) => {
    const mail = c.req.valid('json');
    await transaction(runtime, (tx) => tx.enqueue(devFakeMailJob, mail));
    return c.json({ queued: true as const }, 202);
  });
  return routes;
}
