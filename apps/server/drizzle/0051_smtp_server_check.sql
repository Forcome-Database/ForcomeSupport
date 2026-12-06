-- 合并期第 8 片（待办 09）：163 企业邮箱的 SMTP 服务器与端口并进表约束（0050 已回填）：163 企业邮箱 IMAP 与 SMTP 都要有服务器与
-- 1–65535 的端口，Gmail 四项都为空
ALTER TABLE "channel"."store_mailbox" DROP CONSTRAINT "store_mailbox_imap_server_check";--> statement-breakpoint
ALTER TABLE "channel"."store_mailbox" ADD CONSTRAINT "store_mailbox_imap_server_check" CHECK (("channel"."store_mailbox"."provider" = 'gmail' AND "channel"."store_mailbox"."imap_host" IS NULL AND "channel"."store_mailbox"."imap_port" IS NULL
          AND "channel"."store_mailbox"."smtp_host" IS NULL AND "channel"."store_mailbox"."smtp_port" IS NULL)
        OR ("channel"."store_mailbox"."provider" = 'qiye163' AND "channel"."store_mailbox"."imap_host" IS NOT NULL AND "channel"."store_mailbox"."imap_port" BETWEEN 1 AND 65535
          AND "channel"."store_mailbox"."smtp_host" IS NOT NULL AND "channel"."store_mailbox"."smtp_port" BETWEEN 1 AND 65535));