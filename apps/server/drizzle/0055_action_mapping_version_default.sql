-- 合并期第 17 片（待办 23）：action_mapping.version 补默认值 1，同各表乐观锁的 version 列（migrations.int.test.ts）
ALTER TABLE "integration"."action_mapping" ALTER COLUMN "version" SET DEFAULT 1;