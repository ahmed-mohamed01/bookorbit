// Fork tables are never Drizzle migrations (see FORK_MAINTENANCE.md "Schema decoupling"); every statement is idempotent.
export const STORY_GUIDE_BUILD_STATS_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS "fork_story_guide_build_stats" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"feature" varchar(40) NOT NULL,
	"subject_key" varchar(128) NOT NULL,
	"artifact_sha256" varchar(64) NOT NULL,
	"model_ms" bigint NOT NULL,
	"estimated" boolean NOT NULL,
	"cost_micros" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fork_story_guide_build_stats_job_fk') THEN
		ALTER TABLE "fork_story_guide_build_stats" ADD CONSTRAINT "fork_story_guide_build_stats_job_fk" FOREIGN KEY ("job_id") REFERENCES "public"."ai_jobs"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
`;
