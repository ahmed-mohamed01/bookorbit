export const DISCOVER_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS "discover_provider_cache" (
  "kind" text NOT NULL,
  "domain" text NOT NULL,
  "key" text NOT NULL,
  "payload" text NOT NULL,
  "fetched_at" timestamp with time zone NOT NULL,
  PRIMARY KEY ("kind", "domain", "key")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_user_state" (
  "user_id" integer PRIMARY KEY REFERENCES "public"."users"("id") ON DELETE CASCADE,
  "state" text NOT NULL,
  "sections" text,
  "summary" jsonb,
  "generated_at" timestamp with time zone,
  "attempted_at" timestamp with time zone,
  "due_at" timestamp with time zone,
  "last_viewed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "discover_user_state_due_at_idx" ON "discover_user_state" ("due_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_dismissals" (
  "user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE CASCADE,
  "work_key" text NOT NULL,
  "title" text NOT NULL,
  "authors" jsonb NOT NULL,
  "series_name" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "work_key")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_browse_settings" (
  "user_id" integer PRIMARY KEY REFERENCES "public"."users"("id") ON DELETE CASCADE,
  "sources_off" text[] NOT NULL DEFAULT '{}',
  "awards_off" text[] NOT NULL DEFAULT '{}',
  "page_size" integer NOT NULL DEFAULT 20,
  "library_id" integer,
  "updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_awards" (
  "award_id" text PRIMARY KEY,
  "year" integer,
  "items" text,
  "refreshed_at" timestamp with time zone,
  "attempted_at" timestamp with time zone,
  "due_at" timestamp with time zone NOT NULL,
  "books" jsonb
);
--> statement-breakpoint
ALTER TABLE "discover_awards" ADD COLUMN IF NOT EXISTS "books" jsonb;
--> statement-breakpoint
UPDATE "discover_awards" award
SET "books" = coalesce((
  SELECT jsonb_agg(jsonb_build_object(
    'title', entry->'item'->'title',
    'authors', entry->'item'->'authors',
    'result', entry->'item'->'reason'->'result',
    'audibleId', entry->'item'->'audibleId',
    'isbn13', entry->'item'->'isbn13'
  ) ORDER BY position)
  FROM jsonb_array_elements(CASE
    WHEN jsonb_typeof(award.items::jsonb) = 'array' THEN award.items::jsonb
    WHEN jsonb_typeof(award.items::jsonb->'items') = 'array' THEN award.items::jsonb->'items'
    ELSE '[]'::jsonb
  END) WITH ORDINALITY AS listed(entry, position)
), '[]'::jsonb), "due_at" = now()
WHERE award.books IS NULL AND award.refreshed_at IS NOT NULL AND pg_input_is_valid(award.items, 'jsonb');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_award_years" (
  "award_id" text NOT NULL,
  "year" integer NOT NULL,
  "books" jsonb NOT NULL,
  "details" jsonb NOT NULL,
  "next_attempt_at" timestamp with time zone,
  "lease_until" timestamp with time zone,
  "outage_until" timestamp with time zone,
  PRIMARY KEY ("award_id", "year")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "discover_award_years_pending_idx" ON "discover_award_years" ("year" DESC, "award_id") WHERE "next_attempt_at" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "discover_dismissals" ADD COLUMN IF NOT EXISTS "series_name" text;
--> statement-breakpoint
ALTER TABLE "discover_user_state" ADD COLUMN IF NOT EXISTS "summary" jsonb;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_lists" (
  "list_id" text PRIMARY KEY,
  "source" text NOT NULL,
  "title" text NOT NULL,
  "lane" text,
  "url" text NOT NULL,
  "year" integer,
  "published_at" timestamp with time zone,
  "refreshed_at" timestamp with time zone,
  "attempted_at" timestamp with time zone,
  "due_at" timestamp with time zone NOT NULL,
  "failed_since" timestamp with time zone,
  "lease_until" timestamp with time zone,
  "books" jsonb NOT NULL,
  "details" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_list_budget" (
  "source" text PRIMARY KEY,
  "state" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_exposures" (
  "user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE CASCADE,
  "work_key" text NOT NULL,
  "shown_days" integer NOT NULL DEFAULT 0,
  "last_shown_on" date,
  "first_offered_at" timestamp with time zone,
  "last_offered_at" timestamp with time zone,
  "requested_at" timestamp with time zone,
  "rest_until" timestamp with time zone,
  "skipped" boolean NOT NULL DEFAULT false,
  PRIMARY KEY ("user_id", "work_key")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_likes" (
  "user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE CASCADE,
  "work_key" text NOT NULL,
  "title" text NOT NULL,
  "authors" jsonb NOT NULL,
  "series_name" text,
  "audible_id" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "work_key")
);
--> statement-breakpoint
-- Discover finds owned books by the same normalized keys discover-ownership.repository.ts compares, so each page
-- reads an index rather than every book and author. A database that refuses one keeps starting without it.
DO $$ BEGIN
  CREATE INDEX IF NOT EXISTS "discover_bm_audible_key_idx" ON "book_metadata" ((upper(trim("audible_id"))));
  CREATE INDEX IF NOT EXISTS "discover_bm_isbn13_key_idx" ON "book_metadata" ((regexp_replace("isbn13", '[^0-9]', '', 'g')));
  CREATE INDEX IF NOT EXISTS "discover_authors_name_key_idx" ON "authors" ((regexp_replace(lower(normalize("name", NFKD)), '[^[:alnum:]]', '', 'g')));
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Discover ownership indexes were not created: %', SQLERRM;
END $$;
`;
