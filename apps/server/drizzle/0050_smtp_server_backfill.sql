-- 合并期第 8 片（待办 09）：已登记的 163 企业邮箱回填 SMTP 服务器与端口（规格 3.5、K8：按 IMAP 服务器推出——开头的 imap 换成 smtp，
-- imap.qiye.163.com → smtp.qiye.163.com、imaphz.qiye.163.com → smtphz.qiye.163.com；推不出的取默认 smtp.qiye.163.com；端口 465）。
-- 同 contracts 的 deriveSmtpHost。Gmail 两列留空。下一步（0051）并进表约束
UPDATE "channel"."store_mailbox"
SET
  "smtp_host" = CASE
    WHEN "imap_host" LIKE 'imap_%' THEN 'smtp' || substr("imap_host", 5)
    ELSE 'smtp.qiye.163.com'
  END,
  "smtp_port" = 465
WHERE "provider" = 'qiye163' AND ("smtp_host" IS NULL OR "smtp_port" IS NULL);
