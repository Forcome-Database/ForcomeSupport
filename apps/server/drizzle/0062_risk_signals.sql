-- 合并期第 10 片（待办 16）：代码风险信号——P19「风险信号」页签（K15）的设置 ai.risk_signal_config（只有一行，规格 3.8）、
-- 工单标签 ticket.tag 与 ticket.ticket_tag（规格 3.6；本张只放系统标签「安全事故」，标签库与普通标签随第 55 张）
CREATE TABLE "ai"."risk_signal_config" (
	"id" text PRIMARY KEY NOT NULL,
	"repeat_contact_enabled" boolean DEFAULT true NOT NULL,
	"high_value_enabled" boolean DEFAULT true NOT NULL,
	"high_value_threshold_usd" integer DEFAULT 300 NOT NULL,
	"predraft_platform_risk" boolean DEFAULT true NOT NULL,
	"predraft_repeat_contact" boolean DEFAULT true NOT NULL,
	"predraft_high_value" boolean DEFAULT true NOT NULL,
	"predraft_human_requested" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "risk_signal_config_singleton_check" CHECK ("ai"."risk_signal_config"."id" = 'risk_signals'),
	CONSTRAINT "risk_signal_config_threshold_check" CHECK ("ai"."risk_signal_config"."high_value_threshold_usd" BETWEEN 1 AND 100000)
);
--> statement-breakpoint
CREATE TABLE "ticket"."tag" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"system_code" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tag_system_code_key" UNIQUE("system_code"),
	CONSTRAINT "tag_system_code_check" CHECK ("ticket"."tag"."system_code" IS NULL OR "ticket"."tag"."system_code" IN ('safety_incident'))
);
--> statement-breakpoint
CREATE TABLE "ticket"."ticket_tag" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	"added_by_id" uuid,
	"added_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ticket_tag_ticket_tag_key" UNIQUE("ticket_id","tag_id")
);
--> statement-breakpoint
ALTER TABLE "ticket"."ticket_tag" ADD CONSTRAINT "ticket_tag_ticket_id_ticket_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "ticket"."ticket"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_tag" ADD CONSTRAINT "ticket_tag_tag_id_tag_id_fk" FOREIGN KEY ("tag_id") REFERENCES "ticket"."tag"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_tag_tag_idx" ON "ticket"."ticket_tag" USING btree ("tag_id");--> statement-breakpoint
-- K15 的出厂值：重复联系、高价值都开着，高价值阈值 $300，四类命中后预先起草（PRD 7.4）
INSERT INTO "ai"."risk_signal_config" ("id", "updated_at") VALUES ('risk_signals', now());--> statement-breakpoint
-- 系统标签「安全事故」（18-7）：坐席不能去掉，不占 5 个名额
INSERT INTO "ticket"."tag" ("name", "system_code", "created_at") VALUES ('安全事故', 'safety_incident', now());
