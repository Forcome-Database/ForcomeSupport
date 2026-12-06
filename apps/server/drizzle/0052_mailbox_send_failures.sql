-- 合并期第 8 片（待办 09 验收返工，协调者 2026-12-05）：邮箱的连续失败收、发各记。收信一侧沿用 consecutive_failures；
-- 发信一侧（SMTP 与 Gmail 发信的登录类失败）另记，收信同步成功不清零，任一边满 3 次为连接异常。已有的行发信一侧从 0 算
ALTER TABLE "channel"."mailbox_sync" ADD COLUMN "send_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel"."mailbox_sync" ADD COLUMN "send_failing_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel"."mailbox_sync" ADD COLUMN "send_last_error" text;