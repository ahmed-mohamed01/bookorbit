export const MONITORED_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS "monitored_settings" (
	"id" integer DEFAULT 1 PRIMARY KEY NOT NULL,
	"refresh_cooldown_minutes" integer DEFAULT 10 NOT NULL,
	"sync_enabled" boolean DEFAULT true NOT NULL,
	"sync_interval_hours" integer DEFAULT 12 NOT NULL,
	"release_probe_enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "monitored_settings_single_row_chk" CHECK ("monitored_settings"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "author_catalog_source_works" (
	"work_id" varchar(255) NOT NULL,
	"source" varchar(20) NOT NULL,
	"provider_work_id" varchar(255) NOT NULL,
	CONSTRAINT "author_catalog_source_works_work_id_source_pk" PRIMARY KEY("work_id","source")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "author_catalog_state" (
	"monitor_author_id" varchar(36) PRIMARY KEY NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "author_catalog_works" (
	"id" varchar(255) PRIMARY KEY NOT NULL,
	"monitor_author_id" varchar(36) NOT NULL,
	"title" varchar(1000) NOT NULL,
	"subtitle" varchar(1000),
	"series_name" varchar(500),
	"series_index" varchar(50),
	"series_memberships" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"release_year" integer,
	"ebook_release_date" varchar(10),
	"ebook_date_precision" varchar(5),
	"audio_release_date" varchar(10),
	"audio_date_precision" varchar(5),
	"cover_url" text,
	"description" text,
	"verdict" varchar(10) NOT NULL,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"kind" varchar(20),
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"matched_book_id" integer,
	"matched_ebook_book_id" integer,
	"matched_audio_book_id" integer,
	"owned_formats" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "author_catalog_works_verdict_chk" CHECK ("author_catalog_works"."verdict" in ('verified', 'probable', 'suspect')),
	CONSTRAINT "author_catalog_works_kind_chk" CHECK ("author_catalog_works"."kind" is null or "author_catalog_works"."kind" in ('collection', 'anthology', 'graphic_novel', 'supplemental', 'format_variant', 'duplicate', 'dramatization', 'split_part'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "author_catalog_work_releases" (
	"work_id" varchar(255) NOT NULL,
	"monitor_author_id" varchar(36) NOT NULL,
	"owner_user_id" integer NOT NULL,
	"format" varchar(10) NOT NULL,
	"status" varchar(10) NOT NULL,
	"release_date" varchar(10),
	"date_precision" varchar(5),
	"last_release_date" varchar(10),
	"last_date_precision" varchar(5),
	"last_date_source" varchar(20),
	"previous_release_date" varchar(10),
	"previous_date_precision" varchar(5),
	"date_changed_at" timestamp with time zone,
	"auto_release_date" varchar(10),
	"auto_date_precision" varchar(5),
	"auto_source" varchar(20),
	"auto_changed_at" timestamp with time zone,
	"source" varchar(20),
	"asin" varchar(16),
	"checked_at" timestamp with time zone,
	"next_check_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error_class" varchar(100),
	CONSTRAINT "author_catalog_work_releases_work_id_format_pk" PRIMARY KEY("work_id","format"),
	CONSTRAINT "author_catalog_work_releases_format_chk" CHECK ("author_catalog_work_releases"."format" in ('ebook', 'audiobook')),
	CONSTRAINT "author_catalog_work_releases_status_chk" CHECK ("author_catalog_work_releases"."status" in ('pending', 'expected', 'dated', 'unlisted')),
	CONSTRAINT "author_catalog_work_releases_source_chk" CHECK ("author_catalog_work_releases"."source" is null or "author_catalog_work_releases"."source" in ('hardcover_edition', 'apple', 'amazon', 'amazon_search', 'audible', 'user'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "author_provider_identities" (
	"monitor_author_id" varchar(36) NOT NULL,
	"source" varchar(20) NOT NULL,
	"provider_id" varchar(255) NOT NULL,
	CONSTRAINT "author_provider_identities_monitor_author_id_source_pk" PRIMARY KEY("monitor_author_id","source")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "monitored_author_works" (
	"work_id" varchar(255) PRIMARY KEY NOT NULL,
	"monitor_author_id" varchar(36) NOT NULL,
	"monitor_state" varchar(12) DEFAULT 'monitoring' NOT NULL,
	"monitor_ebook" boolean,
	"monitor_audiobook" boolean,
	"auto_download_ebook" boolean,
	"auto_download_audiobook" boolean,
	"user_visibility" varchar(10),
	"user_kind" varchar(16),
	"ebook_request_id" integer,
	"audiobook_request_id" integer,
	CONSTRAINT "monitored_author_works_monitor_state_chk" CHECK ("monitored_author_works"."monitor_state" in ('monitoring', 'paused', 'stopped')),
	CONSTRAINT "monitored_author_works_user_visibility_chk" CHECK ("monitored_author_works"."user_visibility" is null or "monitored_author_works"."user_visibility" in ('hidden', 'visible')),
	CONSTRAINT "monitored_author_works_user_kind_chk" CHECK ("monitored_author_works"."user_kind" is null or "monitored_author_works"."user_kind" in ('book', 'collection', 'split_part', 'dramatization', 'anthology', 'graphic_novel', 'supplemental', 'format_variant', 'duplicate'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "monitored_authors" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"owner_user_id" integer NOT NULL,
	"author_name" varchar(500) NOT NULL,
	"local_author_id" integer,
	"paused" boolean DEFAULT false NOT NULL,
	"ebook_mode" varchar(20) NOT NULL,
	"ebook_library_id" integer,
	"ebook_folder_id" integer,
	"audiobook_mode" varchar(20) NOT NULL,
	"audiobook_library_id" integer,
	"audiobook_folder_id" integer,
	"added_at" timestamp with time zone NOT NULL,
	"last_refreshed_at" timestamp with time zone,
	"last_sync_attempted_at" timestamp with time zone,
	"fetch_state" varchar(12) NOT NULL DEFAULT 'idle',
	"fetch_error_kind" varchar(20),
	"fetch_error_at" timestamp with time zone,
	"fetch_retry_at" timestamp with time zone,
	"fetch_attempts" smallint NOT NULL DEFAULT 0,
	"fetch_queued_at" timestamp with time zone,
	"fetch_started_at" timestamp with time zone,
	"last_release_check_at" timestamp with time zone,
	CONSTRAINT "monitored_authors_ebook_mode_chk" CHECK ("monitored_authors"."ebook_mode" in ('notify', 'auto-upcoming', 'auto-all', 'off')),
	CONSTRAINT "monitored_authors_audiobook_mode_chk" CHECK ("monitored_authors"."audiobook_mode" in ('notify', 'auto-upcoming', 'auto-all', 'off'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "monitored_books" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"owner_user_id" integer NOT NULL,
	"monitor_author_id" varchar(36) NOT NULL,
	"work_id" varchar(255) NOT NULL,
	"formats" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"added_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "monitored_release_events" (
	"work_id" varchar(255) NOT NULL,
	"monitor_author_id" varchar(36) NOT NULL,
	"owner_user_id" integer NOT NULL,
	"format" varchar(10) NOT NULL,
	"title" varchar(1000),
	"identity_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"release_date" varchar(10) NOT NULL,
	"detected_at" timestamp with time zone NOT NULL,
	"notified_at" timestamp with time zone,
	CONSTRAINT "monitored_release_events_work_id_format_pk" PRIMARY KEY("work_id","format"),
	CONSTRAINT "monitored_release_events_format_chk" CHECK ("monitored_release_events"."format" in ('ebook', 'audiobook'))
);
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'author_catalog_work_releases_monitor_author_id_monitored_authors_id_fk'
	) THEN
		ALTER TABLE "author_catalog_work_releases" ADD CONSTRAINT "author_catalog_work_releases_monitor_author_id_monitored_authors_id_fk" FOREIGN KEY ("monitor_author_id") REFERENCES "public"."monitored_authors"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'author_catalog_work_releases_owner_user_id_users_id_fk'
	) THEN
		ALTER TABLE "author_catalog_work_releases" ADD CONSTRAINT "author_catalog_work_releases_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'author_catalog_source_works_work_id_author_catalog_works_id_fk'
	) THEN
		ALTER TABLE "author_catalog_source_works" ADD CONSTRAINT "author_catalog_source_works_work_id_author_catalog_works_id_fk" FOREIGN KEY ("work_id") REFERENCES "public"."author_catalog_works"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'author_catalog_state_monitor_author_id_monitored_authors_id_fk'
	) THEN
		ALTER TABLE "author_catalog_state" ADD CONSTRAINT "author_catalog_state_monitor_author_id_monitored_authors_id_fk" FOREIGN KEY ("monitor_author_id") REFERENCES "public"."monitored_authors"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'author_catalog_works_monitor_author_id_monitored_authors_id_fk'
	) THEN
		ALTER TABLE "author_catalog_works" ADD CONSTRAINT "author_catalog_works_monitor_author_id_monitored_authors_id_fk" FOREIGN KEY ("monitor_author_id") REFERENCES "public"."monitored_authors"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'author_catalog_works_matched_book_id_books_id_fk'
	) THEN
		ALTER TABLE "author_catalog_works" ADD CONSTRAINT "author_catalog_works_matched_book_id_books_id_fk" FOREIGN KEY ("matched_book_id") REFERENCES "public"."books"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'author_catalog_works_matched_ebook_book_id_books_id_fk'
	) THEN
		ALTER TABLE "author_catalog_works" ADD CONSTRAINT "author_catalog_works_matched_ebook_book_id_books_id_fk" FOREIGN KEY ("matched_ebook_book_id") REFERENCES "public"."books"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'author_catalog_works_matched_audio_book_id_books_id_fk'
	) THEN
		ALTER TABLE "author_catalog_works" ADD CONSTRAINT "author_catalog_works_matched_audio_book_id_books_id_fk" FOREIGN KEY ("matched_audio_book_id") REFERENCES "public"."books"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'author_provider_identities_monitor_author_id_monitored_authors_id_fk'
	) THEN
		ALTER TABLE "author_provider_identities" ADD CONSTRAINT "author_provider_identities_monitor_author_id_monitored_authors_id_fk" FOREIGN KEY ("monitor_author_id") REFERENCES "public"."monitored_authors"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_author_works_work_id_author_catalog_works_id_fk'
	) THEN
		ALTER TABLE "monitored_author_works" ADD CONSTRAINT "monitored_author_works_work_id_author_catalog_works_id_fk" FOREIGN KEY ("work_id") REFERENCES "public"."author_catalog_works"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_author_works_monitor_author_id_monitored_authors_id_fk'
	) THEN
		ALTER TABLE "monitored_author_works" ADD CONSTRAINT "monitored_author_works_monitor_author_id_monitored_authors_id_fk" FOREIGN KEY ("monitor_author_id") REFERENCES "public"."monitored_authors"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_author_works_ebook_request_id_book_requests_id_fk'
	) THEN
		ALTER TABLE "monitored_author_works" ADD CONSTRAINT "monitored_author_works_ebook_request_id_book_requests_id_fk" FOREIGN KEY ("ebook_request_id") REFERENCES "public"."book_requests"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_author_works_audiobook_request_id_book_requests_id_fk'
	) THEN
		ALTER TABLE "monitored_author_works" ADD CONSTRAINT "monitored_author_works_audiobook_request_id_book_requests_id_fk" FOREIGN KEY ("audiobook_request_id") REFERENCES "public"."book_requests"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_authors_owner_user_id_users_id_fk'
	) THEN
		ALTER TABLE "monitored_authors" ADD CONSTRAINT "monitored_authors_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_authors_local_author_id_authors_id_fk'
	) THEN
		ALTER TABLE "monitored_authors" ADD CONSTRAINT "monitored_authors_local_author_id_authors_id_fk" FOREIGN KEY ("local_author_id") REFERENCES "public"."authors"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_authors_ebook_library_id_libraries_id_fk'
	) THEN
		ALTER TABLE "monitored_authors" ADD CONSTRAINT "monitored_authors_ebook_library_id_libraries_id_fk" FOREIGN KEY ("ebook_library_id") REFERENCES "public"."libraries"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_authors_ebook_folder_id_library_folders_id_fk'
	) THEN
		ALTER TABLE "monitored_authors" ADD CONSTRAINT "monitored_authors_ebook_folder_id_library_folders_id_fk" FOREIGN KEY ("ebook_folder_id") REFERENCES "public"."library_folders"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_authors_audiobook_library_id_libraries_id_fk'
	) THEN
		ALTER TABLE "monitored_authors" ADD CONSTRAINT "monitored_authors_audiobook_library_id_libraries_id_fk" FOREIGN KEY ("audiobook_library_id") REFERENCES "public"."libraries"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_authors_audiobook_folder_id_library_folders_id_fk'
	) THEN
		ALTER TABLE "monitored_authors" ADD CONSTRAINT "monitored_authors_audiobook_folder_id_library_folders_id_fk" FOREIGN KEY ("audiobook_folder_id") REFERENCES "public"."library_folders"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_books_owner_user_id_users_id_fk'
	) THEN
		ALTER TABLE "monitored_books" ADD CONSTRAINT "monitored_books_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_books_monitor_author_id_monitored_authors_id_fk'
	) THEN
		ALTER TABLE "monitored_books" ADD CONSTRAINT "monitored_books_monitor_author_id_monitored_authors_id_fk" FOREIGN KEY ("monitor_author_id") REFERENCES "public"."monitored_authors"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_release_events_monitor_author_id_monitored_authors_id_fk'
	) THEN
		ALTER TABLE "monitored_release_events" ADD CONSTRAINT "monitored_release_events_monitor_author_id_monitored_authors_id_fk" FOREIGN KEY ("monitor_author_id") REFERENCES "public"."monitored_authors"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_release_events_owner_user_id_users_id_fk'
	) THEN
		ALTER TABLE "monitored_release_events" ADD CONSTRAINT "monitored_release_events_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "author_catalog_source_works_provider_work_id_idx" ON "author_catalog_source_works" USING btree ("provider_work_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "author_catalog_work_releases_next_check_at_work_id_idx" ON "author_catalog_work_releases" USING btree ("next_check_at","work_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "author_catalog_work_releases_monitor_author_id_idx" ON "author_catalog_work_releases" USING btree ("monitor_author_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "author_catalog_work_releases_owner_user_id_idx" ON "author_catalog_work_releases" USING btree ("owner_user_id");
--> statement-breakpoint
DROP INDEX IF EXISTS "author_catalog_work_releases_next_check_at_idx";
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "author_catalog_works_monitor_author_id_idx" ON "author_catalog_works" USING btree ("monitor_author_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "author_catalog_works_monitor_author_verdict_idx" ON "author_catalog_works" USING btree ("monitor_author_id","verdict");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "monitored_author_works_monitor_author_id_idx" ON "monitored_author_works" USING btree ("monitor_author_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "monitored_authors_owner_user_id_idx" ON "monitored_authors" USING btree ("owner_user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "monitored_books_work_id_idx" ON "monitored_books" USING btree ("work_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "monitored_authors_owner_lower_name_uidx" ON "monitored_authors" USING btree ("owner_user_id",lower("author_name"));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "author_catalog_works_matched_book_id_idx" ON "author_catalog_works" USING btree ("matched_book_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "author_catalog_works_matched_ebook_book_id_idx" ON "author_catalog_works" USING btree ("matched_ebook_book_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "author_catalog_works_matched_audio_book_id_idx" ON "author_catalog_works" USING btree ("matched_audio_book_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "author_catalog_works_title_unaccent_trgm_idx" ON "author_catalog_works" USING gin (public.bookorbit_unaccent("title") gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "monitored_authors_name_unaccent_trgm_idx" ON "monitored_authors" USING gin (public.bookorbit_unaccent("author_name") gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "monitored_books_owner_user_id_idx" ON "monitored_books" USING btree ("owner_user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "monitored_books_owner_monitor_work_uidx" ON "monitored_books" USING btree ("owner_user_id","monitor_author_id","work_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "monitored_release_events_owner_user_id_idx" ON "monitored_release_events" USING btree ("owner_user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "monitored_release_events_monitor_author_id_idx" ON "monitored_release_events" USING btree ("monitor_author_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "monitored_book_metadata_hardcover_id_idx" ON "book_metadata" USING btree ("hardcover_id");
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public'
			AND table_name = 'author_catalog_source_works'
			AND column_name = 'rating_count'
	) THEN
		ALTER TABLE "author_catalog_source_works"
			ADD COLUMN IF NOT EXISTS "rating_average" real,
			ADD COLUMN IF NOT EXISTS "rating_count" integer;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public'
			AND table_name = 'monitored_settings'
			AND column_name = 'release_probe_enabled'
	) THEN
		ALTER TABLE "monitored_settings" ADD COLUMN IF NOT EXISTS "release_probe_enabled" boolean NOT NULL DEFAULT true;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public'
			AND table_name = 'author_catalog_work_releases'
			AND column_name = 'last_date_source'
	) THEN
		ALTER TABLE "author_catalog_work_releases"
			ADD COLUMN IF NOT EXISTS "last_release_date" varchar(10),
			ADD COLUMN IF NOT EXISTS "last_date_precision" varchar(5),
			ADD COLUMN IF NOT EXISTS "previous_release_date" varchar(10),
			ADD COLUMN IF NOT EXISTS "previous_date_precision" varchar(5),
			ADD COLUMN IF NOT EXISTS "date_changed_at" timestamp with time zone,
			ADD COLUMN IF NOT EXISTS "last_date_source" varchar(20);
		UPDATE "author_catalog_work_releases"
		SET "last_release_date" = "release_date",
			"last_date_precision" = "date_precision",
			"last_date_source" = "source",
			"date_changed_at" = COALESCE("date_changed_at", now())
		WHERE "release_date" IS NOT NULL
			AND "source" IS DISTINCT FROM 'user';
	END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "author_catalog_work_releases_track_date"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP = 'UPDATE' THEN
		NEW.last_release_date := OLD.last_release_date;
		NEW.last_date_precision := OLD.last_date_precision;
		NEW.last_date_source := OLD.last_date_source;
		NEW.previous_release_date := OLD.previous_release_date;
		NEW.previous_date_precision := OLD.previous_date_precision;
		NEW.date_changed_at := OLD.date_changed_at;
	END IF;

	IF NEW.release_date IS NULL OR NEW.source = 'user' THEN
		RETURN NEW;
	END IF;

	IF NEW.last_release_date IS NULL
		OR (CASE WHEN NEW.source IS NULL THEN 'inherited' ELSE 'listed' END)
			IS DISTINCT FROM (CASE WHEN NEW.last_date_source IS NULL THEN 'inherited' ELSE 'listed' END) THEN
		NEW.previous_release_date := NULL;
		NEW.previous_date_precision := NULL;
		NEW.last_release_date := NEW.release_date;
		NEW.last_date_precision := NEW.date_precision;
		NEW.last_date_source := NEW.source;
		NEW.date_changed_at := statement_timestamp();
	ELSIF NEW.release_date IS DISTINCT FROM NEW.last_release_date THEN
		IF (length(NEW.release_date) < length(NEW.last_release_date)
				AND left(NEW.last_release_date, length(NEW.release_date)) = NEW.release_date)
			OR (length(NEW.last_release_date) < length(NEW.release_date)
				AND left(NEW.release_date, length(NEW.last_release_date)) = NEW.last_release_date) THEN
			NEW.last_release_date := NEW.release_date;
			NEW.last_date_precision := NEW.date_precision;
			NEW.last_date_source := NEW.source;
		ELSE
			NEW.previous_release_date := NEW.last_release_date;
			NEW.previous_date_precision := NEW.last_date_precision;
			NEW.last_release_date := NEW.release_date;
			NEW.last_date_precision := NEW.date_precision;
			NEW.last_date_source := NEW.source;
			NEW.date_changed_at := statement_timestamp();
		END IF;
	ELSIF NEW.date_precision IS DISTINCT FROM NEW.last_date_precision
		OR NEW.source IS DISTINCT FROM NEW.last_date_source THEN
		NEW.last_date_precision := NEW.date_precision;
		NEW.last_date_source := NEW.source;
	END IF;

	RETURN NEW;
END;
$$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_trigger
		WHERE tgname = 'author_catalog_work_releases_track_date_trg'
			AND tgrelid = 'author_catalog_work_releases'::regclass
			AND NOT tgisinternal
	) THEN
		CREATE TRIGGER "author_catalog_work_releases_track_date_trg"
			BEFORE INSERT OR UPDATE ON "author_catalog_work_releases"
			FOR EACH ROW EXECUTE FUNCTION "author_catalog_work_releases_track_date"();
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public'
			AND table_name = 'author_catalog_work_releases'
			AND column_name = 'auto_changed_at'
	) THEN
		ALTER TABLE "author_catalog_work_releases"
			ADD COLUMN IF NOT EXISTS "auto_release_date" varchar(10),
			ADD COLUMN IF NOT EXISTS "auto_date_precision" varchar(5),
			ADD COLUMN IF NOT EXISTS "auto_source" varchar(20),
			ADD COLUMN IF NOT EXISTS "auto_changed_at" timestamp with time zone;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public'
			AND table_name = 'author_catalog_works'
			AND column_name = 'kind'
	) THEN
		ALTER TABLE "author_catalog_works" ADD COLUMN IF NOT EXISTS "kind" varchar(20);
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public'
			AND table_name = 'monitored_author_works'
			AND column_name = 'user_kind'
	) THEN
		ALTER TABLE "monitored_author_works" ADD COLUMN IF NOT EXISTS "user_kind" varchar(16);
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public'
			AND table_name = 'monitored_authors'
			AND column_name = 'last_release_check_at'
	) THEN
		ALTER TABLE "monitored_authors" ADD COLUMN IF NOT EXISTS "last_release_check_at" timestamp with time zone;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public'
			AND table_name = 'monitored_authors'
			AND column_name = 'last_sync_attempted_at'
	) THEN
		ALTER TABLE "monitored_authors" ADD COLUMN IF NOT EXISTS "last_sync_attempted_at" timestamp with time zone;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public'
			AND table_name = 'monitored_release_events'
			AND column_name = 'title'
	) THEN
		ALTER TABLE "monitored_release_events" ADD COLUMN IF NOT EXISTS "title" varchar(1000);
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'author_catalog_works_kind_chk'
			AND pg_get_constraintdef(oid) NOT LIKE '%dramatization%'
	) THEN
		ALTER TABLE "author_catalog_works" DROP CONSTRAINT "author_catalog_works_kind_chk";
	END IF;
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'author_catalog_works_kind_chk'
	) THEN
		ALTER TABLE "author_catalog_works" ADD CONSTRAINT "author_catalog_works_kind_chk" CHECK ("author_catalog_works"."kind" is null or "author_catalog_works"."kind" in ('collection', 'anthology', 'graphic_novel', 'supplemental', 'format_variant', 'duplicate', 'dramatization', 'split_part'));
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_author_works_user_kind_chk'
			AND pg_get_constraintdef(oid) NOT LIKE '%dramatization%'
	) THEN
		ALTER TABLE "monitored_author_works" DROP CONSTRAINT "monitored_author_works_user_kind_chk";
	END IF;
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_author_works_user_kind_chk'
	) THEN
		ALTER TABLE "monitored_author_works" ADD CONSTRAINT "monitored_author_works_user_kind_chk" CHECK ("monitored_author_works"."user_kind" is null or "monitored_author_works"."user_kind" in ('book', 'collection', 'split_part', 'dramatization', 'anthology', 'graphic_novel', 'supplemental', 'format_variant', 'duplicate'));
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_release_events_work_id_author_catalog_works_id_fk'
	) THEN
		ALTER TABLE "monitored_release_events" DROP CONSTRAINT IF EXISTS "monitored_release_events_work_id_author_catalog_works_id_fk";
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF EXISTS (
		SELECT 1 FROM pg_class
		WHERE relname = 'author_catalog_works_monitor_ebook_release_idx'
			AND relkind = 'i'
	) THEN
		DROP INDEX IF EXISTS "author_catalog_works_monitor_ebook_release_idx";
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF EXISTS (
		SELECT 1 FROM pg_class
		WHERE relname = 'author_catalog_works_monitor_audio_release_idx'
			AND relkind = 'i'
	) THEN
		DROP INDEX IF EXISTS "author_catalog_works_monitor_audio_release_idx";
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF EXISTS (
		SELECT 1 FROM pg_class
		WHERE relname = 'monitored_release_events_pending_idx'
			AND relkind = 'i'
	) THEN
		DROP INDEX IF EXISTS "monitored_release_events_pending_idx";
	END IF;
END $$;
--> statement-breakpoint
-- The catalog guard avoids ACCESS EXCLUSIVE locks on every boot because PostgreSQL locks before
-- evaluating a bare DROP COLUMN IF EXISTS. The inner IF EXISTS makes concurrent boots safe.
DO $$ BEGIN
	IF EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public'
			AND table_name = 'monitored_authors'
			AND column_name = 'is_shared'
	) THEN
		ALTER TABLE "monitored_authors" DROP COLUMN IF EXISTS "is_shared";
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public'
			AND table_name = 'monitored_books'
			AND column_name = 'is_shared'
	) THEN
		ALTER TABLE "monitored_books" DROP COLUMN IF EXISTS "is_shared";
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public'
			AND table_name = 'monitored_release_events'
			AND column_name = 'identity_keys'
	) THEN
		ALTER TABLE "monitored_release_events" ADD COLUMN IF NOT EXISTS "identity_keys" text[] DEFAULT '{}'::text[] NOT NULL;
	END IF;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "monitored_request_ledger" (
	"monitor_author_id" varchar(36) NOT NULL,
	"format" varchar(10) NOT NULL,
	"identity_key" varchar(300) NOT NULL,
	"request_id" integer NOT NULL,
	CONSTRAINT "monitored_request_ledger_monitor_author_id_format_identity_key_pk" PRIMARY KEY("monitor_author_id","format","identity_key"),
	CONSTRAINT "monitored_request_ledger_format_chk" CHECK ("monitored_request_ledger"."format" in ('ebook', 'audiobook'))
);
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_request_ledger_monitor_author_id_monitored_authors_id_fk'
	) THEN
		ALTER TABLE "monitored_request_ledger" ADD CONSTRAINT "monitored_request_ledger_monitor_author_id_monitored_authors_id_fk" FOREIGN KEY ("monitor_author_id") REFERENCES "public"."monitored_authors"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_request_ledger_request_id_book_requests_id_fk'
	) THEN
		ALTER TABLE "monitored_request_ledger" ADD CONSTRAINT "monitored_request_ledger_request_id_book_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."book_requests"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "monitored_request_ledger_request_id_idx" ON "monitored_request_ledger" USING btree ("request_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "monitored_choice_ledger" (
	"monitor_author_id" varchar(36) NOT NULL,
	"identity_key" varchar(300) NOT NULL,
	"work_id" varchar(255),
	"monitor_state" varchar(12),
	"monitor_ebook" boolean,
	"monitor_audiobook" boolean,
	"auto_download_ebook" boolean,
	"auto_download_audiobook" boolean,
	"user_visibility" varchar(10),
	"user_kind" varchar(16),
	CONSTRAINT "monitored_choice_ledger_monitor_author_id_identity_key_pk" PRIMARY KEY("monitor_author_id","identity_key")
);
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_choice_ledger_monitor_author_id_monitored_authors_id_fk'
	) THEN
		ALTER TABLE "monitored_choice_ledger" ADD CONSTRAINT "monitored_choice_ledger_monitor_author_id_monitored_authors_id_fk" FOREIGN KEY ("monitor_author_id") REFERENCES "public"."monitored_authors"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "monitored_choice_ledger" ADD COLUMN IF NOT EXISTS "work_id" varchar(255);
--> statement-breakpoint
ALTER TABLE "author_catalog_works"
	ADD COLUMN IF NOT EXISTS "possible_ebook_book_id" integer,
	ADD COLUMN IF NOT EXISTS "possible_audio_book_id" integer,
	ADD COLUMN IF NOT EXISTS "linked_formats" jsonb DEFAULT '[]'::jsonb NOT NULL,
	ADD COLUMN IF NOT EXISTS "answered_formats" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'author_catalog_works_possible_ebook_book_id_books_id_fk'
	) THEN
		ALTER TABLE "author_catalog_works" ADD CONSTRAINT "author_catalog_works_possible_ebook_book_id_books_id_fk" FOREIGN KEY ("possible_ebook_book_id") REFERENCES "public"."books"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'author_catalog_works_possible_audio_book_id_books_id_fk'
	) THEN
		ALTER TABLE "author_catalog_works" ADD CONSTRAINT "author_catalog_works_possible_audio_book_id_books_id_fk" FOREIGN KEY ("possible_audio_book_id") REFERENCES "public"."books"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "author_catalog_works_possible_ebook_book_id_idx" ON "author_catalog_works" USING btree ("possible_ebook_book_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "author_catalog_works_possible_audio_book_id_idx" ON "author_catalog_works" USING btree ("possible_audio_book_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "monitored_match_overrides" (
	"monitor_author_id" varchar(36) NOT NULL,
	"format" varchar(10) NOT NULL,
	"identity_key" varchar(300) NOT NULL,
	"book_id" integer NOT NULL,
	"decision" varchar(10) NOT NULL,
	"work_id" varchar(255),
	"decided_at" timestamp with time zone NOT NULL,
	CONSTRAINT "monitored_match_overrides_monitor_author_id_format_identity_key_book_id_pk" PRIMARY KEY("monitor_author_id","format","identity_key","book_id"),
	CONSTRAINT "monitored_match_overrides_format_chk" CHECK ("monitored_match_overrides"."format" in ('ebook', 'audiobook')),
	CONSTRAINT "monitored_match_overrides_decision_chk" CHECK ("monitored_match_overrides"."decision" in ('link', 'reject'))
);
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_match_overrides_monitor_author_id_monitored_authors_id_fk'
	) THEN
		ALTER TABLE "monitored_match_overrides" ADD CONSTRAINT "monitored_match_overrides_monitor_author_id_monitored_authors_id_fk" FOREIGN KEY ("monitor_author_id") REFERENCES "public"."monitored_authors"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'monitored_match_overrides_book_id_books_id_fk'
	) THEN
		ALTER TABLE "monitored_match_overrides" ADD CONSTRAINT "monitored_match_overrides_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "monitored_match_overrides_book_id_idx" ON "monitored_match_overrides" USING btree ("book_id");
--> statement-breakpoint
ALTER TABLE "monitored_author_works" ADD COLUMN IF NOT EXISTS "auto_download_ebook" boolean;
--> statement-breakpoint
ALTER TABLE "monitored_author_works" ADD COLUMN IF NOT EXISTS "auto_download_audiobook" boolean;
--> statement-breakpoint
ALTER TABLE "monitored_choice_ledger" ADD COLUMN IF NOT EXISTS "auto_download_ebook" boolean;
--> statement-breakpoint
ALTER TABLE "monitored_choice_ledger" ADD COLUMN IF NOT EXISTS "auto_download_audiobook" boolean;
--> statement-breakpoint
ALTER TABLE "monitored_authors" ADD COLUMN IF NOT EXISTS "fetch_state" varchar(12) NOT NULL DEFAULT 'idle';
--> statement-breakpoint
ALTER TABLE "monitored_authors" ADD COLUMN IF NOT EXISTS "fetch_error_kind" varchar(20);
--> statement-breakpoint
ALTER TABLE "monitored_authors" ADD COLUMN IF NOT EXISTS "fetch_error_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "monitored_authors" ADD COLUMN IF NOT EXISTS "fetch_retry_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "monitored_authors" ADD COLUMN IF NOT EXISTS "fetch_attempts" smallint NOT NULL DEFAULT 0;
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'monitored_authors_fetch_state_chk') THEN
  ALTER TABLE "monitored_authors" ADD CONSTRAINT "monitored_authors_fetch_state_chk" CHECK ("fetch_state" in ('idle', 'queued', 'fetching', 'failed'));
 END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'monitored_authors_fetch_error_kind_chk') THEN
  ALTER TABLE "monitored_authors" ADD CONSTRAINT "monitored_authors_fetch_error_kind_chk" CHECK ("fetch_error_kind" in ('timeout', 'rate_limited', 'unavailable', 'auth_failed', 'author_gone', 'not_configured'));
 END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "monitored_authors_fetch_pending_idx" ON "monitored_authors" ("fetch_state","added_at","id") WHERE "fetch_state" <> 'idle';
--> statement-breakpoint
ALTER TABLE "monitored_authors" ADD COLUMN IF NOT EXISTS "fetch_queued_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "monitored_authors" ADD COLUMN IF NOT EXISTS "fetch_started_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "monitored_authors_fetch_owner_idx" ON "monitored_authors" ("owner_user_id","fetch_state") WHERE "fetch_state" <> 'idle';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "monitored_authors_fetch_finish_idx" ON "monitored_authors" ("owner_user_id",(coalesce("fetch_error_at", "last_refreshed_at")),"id" COLLATE "C");
--> statement-breakpoint
ALTER TABLE "author_catalog_works" ADD COLUMN IF NOT EXISTS "audio_cover_url" text;
--> statement-breakpoint
ALTER TABLE "author_catalog_works" ADD COLUMN IF NOT EXISTS "audio_program" varchar(20);
--> statement-breakpoint
ALTER TABLE "author_catalog_work_releases"
	ADD COLUMN IF NOT EXISTS "pattern_class" varchar(12),
	ADD COLUMN IF NOT EXISTS "pattern_basis" varchar(20),
	ADD COLUMN IF NOT EXISTS "pattern_sample" smallint,
	ADD COLUMN IF NOT EXISTS "pattern_share" smallint,
	ADD COLUMN IF NOT EXISTS "expected_date" varchar(10),
	ADD COLUMN IF NOT EXISTS "expected_precision" varchar(5),
	ADD COLUMN IF NOT EXISTS "expected_from" varchar(10),
	ADD COLUMN IF NOT EXISTS "expected_to" varchar(10),
	ADD COLUMN IF NOT EXISTS "pattern_computed_at" timestamp with time zone;
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'author_catalog_work_releases_pattern_class_chk') THEN
  ALTER TABLE "author_catalog_work_releases" ADD CONSTRAINT "author_catalog_work_releases_pattern_class_chk" CHECK ("pattern_class" is null or "pattern_class" in ('same_day', 'ebook_first', 'audio_first', 'audio_only', 'unknown'));
 END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'author_catalog_work_releases_pattern_basis_chk') THEN
  ALTER TABLE "author_catalog_work_releases" ADD CONSTRAINT "author_catalog_work_releases_pattern_basis_chk" CHECK ("pattern_basis" is null or "pattern_basis" in ('observed', 'print_edition', 'audible_original', 'series', 'author', 'mixed', 'none'));
 END IF;
END $$;
--> statement-breakpoint
UPDATE "author_catalog_work_releases" SET "next_check_at" = least("next_check_at", now() + random() * interval '3 days') WHERE "pattern_class" IS NULL AND ("status" = 'unlisted' OR ("status" = 'expected' AND "release_date" IS NULL)) AND "next_check_at" > now();
`;
