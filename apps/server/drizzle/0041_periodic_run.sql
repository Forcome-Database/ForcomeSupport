CREATE TABLE "core"."periodic_run" (
	"job_name" text NOT NULL,
	"business_date" date NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "periodic_run_job_name_business_date_pk" PRIMARY KEY("job_name","business_date"),
	CONSTRAINT "periodic_run_status_check" CHECK ("core"."periodic_run"."status" IN ('running', 'done', 'failed')),
	CONSTRAINT "periodic_run_finished_check" CHECK (("core"."periodic_run"."status" = 'done') = ("core"."periodic_run"."finished_at" IS NOT NULL))
);
