import { and, eq, gt } from 'drizzle-orm';
import { transaction, type Logger, type Runtime } from '../core';
import {
  ExternalServiceError,
  gmailClient,
  smtpClient,
  type IntegrationClients,
} from '../integration';
import { mailboxTarget, type MailboxTarget } from './mail-ingest';
import { recordMailboxSendSuccess } from './mailbox-health';
import { mailboxSync, storeMailbox } from './schema';

/*
 * 进线邮箱发信一侧的校验（待办 09 验收返工，协调者 2026-12-05，ADR 0015 修订第 8 片）：连续失败收、发各记（mailbox-health.ts），
 * 收信同步成功不清发信一侧，所以发信一侧要有自己的「登录成功」——
 * - 163 企业邮箱：用已保存的授权码登录 SMTP（只登录、不发信，同按行测试的 SMTP 一行）；
 * - Gmail：以该邮箱身份换一个 gmail.send 的新访问令牌（GmailClient.verifySend，全域委派撤了发信授权就换不到）。
 * 通过就清零发信一侧（recordMailboxSendSuccess：原来满 3 次、收信也好的随即恢复，待发队列立即冲刷）。没通过只记日志、不计入连续失败
 * （计数只认真实发信，同收信一侧「测试连接不改连接状态」的口径，免得点测试把邮箱推成连接异常）。
 * 用在渠道卡「测试连接」/「重新检测」（K20、G5）与店铺保存之后（管理员重新填写授权码即恢复，AC-TK-26）
 */

/** 校验一个进线邮箱的发信一侧；通过返回 true（并清零发信一侧） */
export async function verifyMailboxSend(
  runtime: Runtime,
  clients: IntegrationClients,
  target: MailboxTarget,
  logger: Logger,
): Promise<boolean> {
  const scope = { id: target.storeId, adapterMode: target.adapterMode };
  try {
    if (target.provider === 'gmail') {
      await clients.forStore(gmailClient, scope).verifySend(target.address);
    } else {
      if (!target.smtpHost || !target.smtpPort) return false;
      await clients
        .forStore(smtpClient, scope)
        .verify({ address: target.address, host: target.smtpHost, port: target.smtpPort });
    }
  } catch (error) {
    if (!(error instanceof ExternalServiceError)) throw error;
    logger.warn({ err: error, mailbox: target.address }, '发信一侧校验没通过');
    return false;
  }
  await transaction(runtime, (tx) => recordMailboxSendSuccess(tx, target.address, target.provider));
  return true;
}

/**
 * 店铺保存之后：这个店铺里发信一侧有连续失败的进线邮箱各校验一次（重新填写授权码、改 SMTP 服务器后不用再点「重新检测」）。
 * 返回校验通过的个数
 */
export async function verifyStoreMailboxSends(
  runtime: Runtime,
  clients: IntegrationClients,
  storeId: string,
  logger: Logger,
): Promise<number> {
  const failing = await runtime.db
    .select({ address: mailboxSync.address })
    .from(mailboxSync)
    .innerJoin(storeMailbox, eq(storeMailbox.address, mailboxSync.address))
    .where(and(eq(storeMailbox.storeId, storeId), gt(mailboxSync.sendFailures, 0)))
    .orderBy(mailboxSync.address);
  let passed = 0;
  for (const { address } of failing) {
    const target = await mailboxTarget(runtime.db, address);
    if (target && (await verifyMailboxSend(runtime, clients, target, logger))) passed += 1;
  }
  return passed;
}
