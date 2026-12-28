// Audiobookshelf schema bootstrap SQL, embedded as a string rather than shipped as a .sql
// asset. The SWC watch builder does not reliably copy assets into dist, and a missing file
// makes the entire app fail to boot. Embedding removes that build-config coupling so this
// works identically in dev watch, nest build, tests and Docker.
export const AUDIOBOOKSHELF_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS "audiobookshelf_book_state" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"abs_library_item_id" varchar(255) NOT NULL,
	"abs_title" varchar(1000),
	"abs_author_name" varchar(1000),
	"abs_series_name" varchar(1000),
	"abs_library_name" varchar(500),
	"abs_path" text,
	"abs_library_id" varchar(255),
	"book_id" integer,
	"match_method" varchar(20),
	"match_confidence" real,
	"needs_review" boolean DEFAULT false NOT NULL,
	"match_error" text,
	"last_match_attempt_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	"last_synced_abs_update" bigint,
	"last_synced_position_abs_update" bigint,
	"last_synced_progress_at" timestamp with time zone,
	"push_pending_at" timestamp with time zone,
	"read_undone_at" bigint,
	"sync_error" text,
	"sync_excluded" boolean DEFAULT false NOT NULL,
	"manual_unlinked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audiobookshelf_book_state_user_item_uidx" UNIQUE("user_id","abs_library_item_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audiobookshelf_user_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"server_url" varchar(2048) NOT NULL,
	"api_token" varchar(2048) NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"sync_status" boolean DEFAULT true NOT NULL,
	"sync_position" boolean DEFAULT true NOT NULL,
	"push_position" boolean DEFAULT false NOT NULL,
	"sync_sessions" boolean DEFAULT true NOT NULL,
	"excluded_library_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"path_mappings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"stale_count" integer DEFAULT 0 NOT NULL,
	"last_synced_at" timestamp with time zone,
	"last_sync_error" text,
	"last_session_watermark" bigint,
	"session_backfill_cursor_page" integer,
	"session_backfill_max_updated" bigint,
	"initial_reconcile_completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audiobookshelf_user_settings_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
ALTER TABLE "audiobookshelf_user_settings" ADD COLUMN IF NOT EXISTS "initial_reconcile_completed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "audiobookshelf_user_settings" ADD COLUMN IF NOT EXISTS "path_mappings" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "audiobookshelf_user_settings" ADD COLUMN IF NOT EXISTS "stale_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "audiobookshelf_user_settings" ADD COLUMN IF NOT EXISTS "push_position" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "audiobookshelf_user_settings" ADD COLUMN IF NOT EXISTS "last_run_finished_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "audiobookshelf_user_settings" ADD COLUMN IF NOT EXISTS "last_run_kind" varchar(16);
--> statement-breakpoint
ALTER TABLE "audiobookshelf_user_settings" ADD COLUMN IF NOT EXISTS "last_run_error" text;
--> statement-breakpoint
ALTER TABLE "audiobookshelf_user_settings" ADD COLUMN IF NOT EXISTS "token_rejected_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "audiobookshelf_book_state" ADD COLUMN IF NOT EXISTS "sync_included" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "audiobookshelf_book_state" ADD COLUMN IF NOT EXISTS "catch_up_pending" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "audiobookshelf_book_state" ADD COLUMN IF NOT EXISTS "push_pending_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "audiobookshelf_book_state" ADD COLUMN IF NOT EXISTS "abs_series_name" varchar(1000);
--> statement-breakpoint
ALTER TABLE "audiobookshelf_book_state" ADD COLUMN IF NOT EXISTS "abs_library_name" varchar(500);
--> statement-breakpoint
ALTER TABLE "audiobookshelf_book_state" ADD COLUMN IF NOT EXISTS "abs_path" text;
--> statement-breakpoint
ALTER TABLE "audiobookshelf_book_state" ADD COLUMN IF NOT EXISTS "abs_library_id" varchar(255);
--> statement-breakpoint
ALTER TABLE "audiobookshelf_book_state" ADD COLUMN IF NOT EXISTS "read_undone_at" bigint;
--> statement-breakpoint
ALTER TABLE "audiobookshelf_book_state" DROP COLUMN IF EXISTS "last_synced_progress";
--> statement-breakpoint
ALTER TABLE "audiobookshelf_book_state" DROP COLUMN IF EXISTS "last_synced_status";
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'audiobookshelf_book_state_user_id_users_id_fk'
	) THEN
		ALTER TABLE "audiobookshelf_book_state" ADD CONSTRAINT "audiobookshelf_book_state_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'audiobookshelf_book_state_book_id_books_id_fk'
	) THEN
		ALTER TABLE "audiobookshelf_book_state" ADD CONSTRAINT "audiobookshelf_book_state_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'audiobookshelf_user_settings_user_id_users_id_fk'
	) THEN
		ALTER TABLE "audiobookshelf_user_settings" ADD CONSTRAINT "audiobookshelf_user_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audiobookshelf_book_state_user_book_idx" ON "audiobookshelf_book_state" USING btree ("user_id","book_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audiobookshelf_book_state_user_push_pending_idx" ON "audiobookshelf_book_state" USING btree ("user_id","push_pending_at") WHERE "push_pending_at" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "books_library_updated_at_idx" ON "books" USING btree ("library_id","updated_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bm_audible_id_norm_idx" ON "book_metadata" USING btree (upper(trim("audible_id")));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bm_isbn10_norm_idx" ON "book_metadata" USING btree (upper(trim("isbn10")));
--> statement-breakpoint
-- Restore the upstream index on databases where an earlier fork bootstrap dropped it.
DO $$ BEGIN
	IF EXISTS (
		SELECT 1 FROM pg_indexes
		WHERE schemaname = 'public' AND tablename = 'book_metadata' AND indexname = 'bm_google_books_id_idx'
	) AND NOT EXISTS (
		SELECT 1 FROM pg_indexes
		WHERE schemaname = 'public' AND tablename = 'book_metadata' AND indexname = 'bm_audible_id_idx'
	) THEN
		CREATE INDEX "bm_audible_id_idx" ON "book_metadata" USING btree ("audible_id") WHERE "book_metadata"."audible_id" is not null;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'reading_attempts_origin_chk'
			AND pg_get_constraintdef(oid) LIKE '%audiobookshelf%'
	) THEN
		ALTER TABLE "reading_attempts" DROP CONSTRAINT IF EXISTS "reading_attempts_origin_chk";
		ALTER TABLE "reading_attempts" ADD CONSTRAINT "reading_attempts_origin_chk" CHECK ("reading_attempts"."origin" in ('manual', 'bookorbit', 'kobo', 'koreader', 'hardcover', 'audiobookshelf', 'migration'));
	END IF;
END $$;
--> statement-breakpoint
UPDATE "reading_attempts" SET "external_provider" = NULL, "external_id" = NULL WHERE "external_provider" = 'audiobookshelf';
--> statement-breakpoint
DO $$ BEGIN
	IF EXISTS (
		SELECT 1
		FROM information_schema.columns
		WHERE table_schema = 'public'
			AND table_name = 'reading_sessions'
			AND column_name = 'source'
			AND character_maximum_length < 20
	) THEN
		ALTER TABLE "reading_sessions" ALTER COLUMN "source" SET DATA TYPE varchar(20);
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF EXISTS (
		SELECT 1
		FROM information_schema.columns
		WHERE table_schema = 'public'
			AND table_name = 'reading_session_deletions'
			AND column_name = 'source'
			AND character_maximum_length < 20
	) THEN
		ALTER TABLE "reading_session_deletions" ALTER COLUMN "source" SET DATA TYPE varchar(20);
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'reading_sessions_source_chk'
			AND pg_get_constraintdef(oid) LIKE '%audiobookshelf%'
			AND pg_get_constraintdef(oid) LIKE '%android%'
	) THEN
		ALTER TABLE "reading_sessions" DROP CONSTRAINT IF EXISTS "reading_sessions_source_chk";
		ALTER TABLE "reading_sessions" ADD CONSTRAINT "reading_sessions_source_chk" CHECK ("reading_sessions"."source" in ('web', 'ios', 'watchos', 'android', 'koreader', 'manual', 'kobo', 'audiobookshelf'));
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF to_regclass('public.fork_parked_check_rows') IS NOT NULL THEN
		UPDATE "reading_sessions" rs SET "source" = p."original_value"
		FROM "fork_parked_check_rows" p
		WHERE p."table_name" = 'reading_sessions' AND p."column_name" = 'source' AND p."row_id" = rs."id" AND rs."source" IS NULL;
		DELETE FROM "fork_parked_check_rows" WHERE "table_name" = 'reading_sessions' AND "column_name" = 'source';
	END IF;
END $$;
--> statement-breakpoint
UPDATE "reading_sessions" SET "session_type" = 'listen' WHERE "source" = 'audiobookshelf' AND "session_type" = 'read';
`;
