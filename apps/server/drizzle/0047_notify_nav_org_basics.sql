CREATE TABLE "core"."work_calendar" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"workdays" smallint[] NOT NULL,
	"start_time" text NOT NULL,
	"end_time" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "work_calendar_effective_at_unique" UNIQUE("effective_at"),
	CONSTRAINT "work_calendar_workdays_check" CHECK (cardinality("core"."work_calendar"."workdays") > 0 AND "core"."work_calendar"."workdays" <@ '{1,2,3,4,5,6,7}'::smallint[]),
	CONSTRAINT "work_calendar_times_check" CHECK ("core"."work_calendar"."start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "core"."work_calendar"."end_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "core"."work_calendar"."end_time" > "core"."work_calendar"."start_time")
);
--> statement-breakpoint
CREATE TABLE "org"."team_setting" (
	"id" text PRIMARY KEY NOT NULL,
	"backup_approver_id" uuid,
	"sales_contact_id" uuid,
	"safety_roles" text[] DEFAULT '{supervisor,aftersales_owner}'::text[] NOT NULL,
	"safety_member_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "team_setting_singleton_check" CHECK ("org"."team_setting"."id" = 'team')
);
--> statement-breakpoint
-- 审计来源（合并期规格 3.1）：已有记录按操作人类型回填——成员操作都来自内网会话，系统操作都是后台任务
ALTER TABLE "core"."audit_log" ADD COLUMN "source" text;--> statement-breakpoint
UPDATE "core"."audit_log" SET "source" = CASE WHEN "actor_type" = 'system' THEN 'system' ELSE 'intranet' END;--> statement-breakpoint
ALTER TABLE "core"."audit_log" ALTER COLUMN "source" SET NOT NULL;--> statement-breakpoint
-- 接收原因（合并期规格 2.6）：第一期的通知都是按角色发的
ALTER TABLE "core"."notification" ADD COLUMN "reason" text;--> statement-breakpoint
UPDATE "core"."notification" SET "reason" = 'role';--> statement-breakpoint
ALTER TABLE "core"."notification" ALTER COLUMN "reason" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."work_notification" ADD COLUMN "open_url" text;--> statement-breakpoint
ALTER TABLE "org"."session" ADD COLUMN "origin" text DEFAULT 'intranet' NOT NULL;--> statement-breakpoint
ALTER TABLE "org"."team_setting" ADD CONSTRAINT "team_setting_backup_approver_id_member_id_fk" FOREIGN KEY ("backup_approver_id") REFERENCES "org"."member"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org"."team_setting" ADD CONSTRAINT "team_setting_sales_contact_id_member_id_fk" FOREIGN KEY ("sales_contact_id") REFERENCES "org"."member"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."audit_log" ADD CONSTRAINT "audit_log_source_check" CHECK ("core"."audit_log"."source" IN ('intranet', 'mobile_approval', 'factory_portal', 'system', 'command'));--> statement-breakpoint
ALTER TABLE "core"."audit_log" ADD CONSTRAINT "audit_log_source_actor_check" CHECK (("core"."audit_log"."actor_type" = 'system') = ("core"."audit_log"."source" IN ('system', 'command')));--> statement-breakpoint
ALTER TABLE "core"."notification" ADD CONSTRAINT "notification_reason_check" CHECK ("core"."notification"."reason" IN ('role', 'assignee', 'backup_approver', 'designated'));--> statement-breakpoint
ALTER TABLE "org"."session" ADD CONSTRAINT "session_origin_check" CHECK ("org"."session"."origin" IN ('intranet', 'factory_portal', 'mobile_approval'));--> statement-breakpoint
-- 工作时间的初始版本（R-CL-01）：周一至周五 09:00–18:00 北京时间，从 1970-01-01 起生效，任何时刻都取得到一版
INSERT INTO "core"."work_calendar" ("effective_at", "workdays", "start_time", "end_time", "created_at")
VALUES ('1970-01-01T00:00:00Z', '{1,2,3,4,5}', '09:00', '18:00', now());--> statement-breakpoint
-- 团队设置只有一行：备用审批人与销售对接人待 P20 填，安全事故默认客服主管、售后负责人
INSERT INTO "org"."team_setting" ("id", "updated_at") VALUES ('team', now());
