-- 合并期第 9 片 ①（待办 10）：编辑锁（R-TK-06，规格 3.6）——一张工单最多一行的租约，按最后一次用户操作满 5 分钟释放；
-- 末尾给回复检查 check 用途写上提示词与输出模式的在用版本 v1（手写回复的检查，规格 3.8、PRD 7.5；迁移 0053 只给了已有提示词的用途）
CREATE TABLE "ticket"."edit_lock" (
	"ticket_id" uuid PRIMARY KEY NOT NULL,
	"holder_id" uuid NOT NULL,
	"acquired_at" timestamp with time zone NOT NULL,
	"last_activity_at" timestamp with time zone NOT NULL,
	"taken_over_from_id" uuid,
	CONSTRAINT "edit_lock_activity_after_acquired" CHECK ("ticket"."edit_lock"."last_activity_at" >= "ticket"."edit_lock"."acquired_at")
);
--> statement-breakpoint
ALTER TABLE "ticket"."edit_lock" ADD CONSTRAINT "edit_lock_ticket_id_ticket_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "ticket"."ticket"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "edit_lock_last_activity_idx" ON "ticket"."edit_lock" USING btree ("last_activity_at");--> statement-breakpoint
UPDATE "integration"."model_use" SET "prompt_version" = 'v1', "schema_version" = 'v1', "updated_at" = now()
  WHERE "use" = 'check' AND "prompt_version" IS NULL AND "schema_version" IS NULL;
