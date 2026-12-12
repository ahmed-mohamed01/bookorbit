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
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "work_key")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discover_awards" (
  "award_id" text PRIMARY KEY,
  "year" integer,
  "items" text,
  "refreshed_at" timestamp with time zone,
  "attempted_at" timestamp with time zone,
  "due_at" timestamp with time zone NOT NULL
);
`;
