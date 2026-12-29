import { DISCOVER_LIKE_BUILD_DELAY_MS, REVIEWS_WAITING_BUILD_DELAY_MS } from '../discover.constants';

export const DISCOVER_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS "discover_tier_import" (
  "singleton" boolean PRIMARY KEY CHECK ("singleton"),
  "version" uuid NOT NULL,
  "uploaded" boolean NOT NULL,
  "imported_at" timestamp with time zone NOT NULL,
  "series" integer NOT NULL,
  "lists" integer NOT NULL,
  "ratings" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_tier_series" (
  "id" text PRIMARY KEY,
  "title" text NOT NULL,
  "author" text NOT NULL,
  "slug" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_tier_ratings" (
  "list_number" integer NOT NULL,
  "series_id" text NOT NULL REFERENCES "discover_tier_series"("id"),
  "letter" text NOT NULL CHECK ("letter" IN ('S', 'A', 'B', 'C', 'D', 'E', 'F', 'DNF')),
  PRIMARY KEY ("list_number", "series_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_reddit_reads" (
  "month" text PRIMARY KEY,
  "reads" integer NOT NULL DEFAULT 0,
  "stopped_reason" text,
  "updated_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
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
  "cover_url" text,
  "upstream_hash" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "work_key")
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "discover_saved_books" (
  "user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE CASCADE,
  "work_key" text NOT NULL,
  "title" text NOT NULL,
  "authors" jsonb NOT NULL,
  "series_name" text,
  "series_index" text,
  "cover_url" text,
  "audible_id" text,
  "upstream_hash" text NOT NULL,
  "saved_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "work_key")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "discover_saved_books_user_hash_idx" ON "discover_saved_books" ("user_id", "upstream_hash");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "discover_saved_lists" (
  "user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE CASCADE,
  "card_id" text NOT NULL,
  "snapshot" jsonb NOT NULL,
  "saved_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "card_id")
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "discover_saved_lists_user_saved_idx" ON "discover_saved_lists" ("user_id", "saved_at" DESC, "card_id");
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
ALTER TABLE "discover_dismissals" ADD COLUMN IF NOT EXISTS "cover_url" text;
--> statement-breakpoint
ALTER TABLE "discover_dismissals" ADD COLUMN IF NOT EXISTS "upstream_hash" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "discover_dismissals_user_hash_idx" ON "discover_dismissals" ("user_id", "upstream_hash");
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
  "details" jsonb NOT NULL,
  "web_article" jsonb
);
--> statement-breakpoint
ALTER TABLE "discover_lists" ADD COLUMN IF NOT EXISTS "web_article" jsonb;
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
CREATE TABLE IF NOT EXISTS "discover_latest_seen" (
  "card_id" text PRIMARY KEY,
  "first_seen_at" timestamp with time zone NOT NULL,
  "baseline" boolean NOT NULL,
  "entries" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_latest_state" (
  "user_id" integer PRIMARY KEY REFERENCES "public"."users"("id") ON DELETE CASCADE,
  "ranked_at" timestamp with time zone NOT NULL,
  "fingerprint" text NOT NULL,
  "cards" jsonb NOT NULL,
  "made_seen" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_latest_opens" (
  "user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE CASCADE,
  "card_id" text NOT NULL,
  "opened_at" timestamp with time zone NOT NULL,
  PRIMARY KEY ("user_id", "card_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_tastes" (
  "user_id" integer PRIMARY KEY REFERENCES "public"."users"("id") ON DELETE CASCADE,
  "tastes" jsonb NOT NULL,
  "built_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_my_review_settings" (
  "user_id" integer PRIMARY KEY REFERENCES "public"."users"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT true,
  "generation" integer NOT NULL DEFAULT 0,
  "shown_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "discover_my_review_settings" ADD COLUMN IF NOT EXISTS "shown_at" timestamp with time zone;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_my_reviews" (
  "user_id" integer NOT NULL,
  "book_id" integer NOT NULL,
  "work_key" text NOT NULL,
  "review_hash" text NOT NULL,
  "record_hash" text NOT NULL,
  "extraction" jsonb,
  "vector_model" jsonb,
  "vectors" text,
  PRIMARY KEY ("user_id", "book_id"),
  FOREIGN KEY ("user_id", "book_id") REFERENCES "public"."user_book_notes"("user_id", "book_id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION discover_my_review_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  next_due timestamp with time zone;
BEGIN
  DELETE FROM discover_my_reviews WHERE user_id = OLD.user_id AND book_id = OLD.book_id;
  IF FOUND THEN
    next_due := clock_timestamp() + CASE
      WHEN TG_OP = 'DELETE' THEN interval '${DISCOVER_LIKE_BUILD_DELAY_MS} milliseconds'
      WHEN OLD.user_id IS DISTINCT FROM NEW.user_id OR OLD.book_id IS DISTINCT FROM NEW.book_id
        OR NEW.note IS NULL OR NEW.note ~ '^[[:space:]]*$' THEN interval '${DISCOVER_LIKE_BUILD_DELAY_MS} milliseconds'
      ELSE interval '${REVIEWS_WAITING_BUILD_DELAY_MS} milliseconds'
    END;
    UPDATE discover_user_state SET due_at = next_due
    WHERE user_id = OLD.user_id AND (due_at IS NULL OR due_at > next_due)
      AND EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id);
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER discover_my_review_changed BEFORE UPDATE OF note, user_id, book_id ON user_book_notes
FOR EACH ROW WHEN (OLD.note IS DISTINCT FROM NEW.note OR OLD.user_id IS DISTINCT FROM NEW.user_id OR OLD.book_id IS DISTINCT FROM NEW.book_id)
EXECUTE FUNCTION discover_my_review_changed();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER discover_my_review_deleted BEFORE DELETE ON user_book_notes
FOR EACH ROW EXECUTE FUNCTION discover_my_review_changed();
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
