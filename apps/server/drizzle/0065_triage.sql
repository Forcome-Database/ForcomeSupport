-- 首次上线第 12 片「分诊」（待办 18）：来信的分析结果补几列——模型给的意图（坐席改意图后留着）、改意图的时刻与改的人、分析写下的时刻与明细
-- （原文片段、缺少的事实、依据、一致性、代码改判等）；末尾两条回填
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "model_intent" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "intent_corrected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "intent_corrected_by_name" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "analyzed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "analysis_detail" jsonb;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD CONSTRAINT "ticket_message_analysis" CHECK (("ticket"."ticket_message"."analyzed_at" IS NULL) = ("ticket"."ticket_message"."analysis_detail" IS NULL)
        AND ("ticket"."ticket_message"."analyzed_at" IS NULL OR ("ticket"."ticket_message"."direction" = 'inbound' AND "ticket"."ticket_message"."sentiment" IS NOT NULL AND "ticket"."ticket_message"."urgency" IS NOT NULL))
        AND ("ticket"."ticket_message"."intent_corrected_at" IS NULL OR "ticket"."ticket_message"."analyzed_at" IS NOT NULL)
        AND ("ticket"."ticket_message"."intent_corrected_at" IS NULL) = ("ticket"."ticket_message"."intent_corrected_by_name" IS NULL));--> statement-breakpoint
-- 分诊 triage 用途写上提示词与输出模式的在用版本 v1（迁移 0053 只给了已有提示词的用途）
UPDATE "integration"."model_use" SET "prompt_version" = 'v1', "schema_version" = 'v1', "updated_at" = now()
  WHERE "use" = 'triage' AND "prompt_version" IS NULL AND "schema_version" IS NULL;--> statement-breakpoint
-- 流水线桩的转人工原因 pipeline_stub 删掉：只有开发、测试库里有（桩只在开发测试环境出现过），一律改成过渡用的 triage_result
UPDATE "ticket"."ticket" SET "handoff_reason" = 'triage_result' WHERE "handoff_reason" = 'pipeline_stub';
