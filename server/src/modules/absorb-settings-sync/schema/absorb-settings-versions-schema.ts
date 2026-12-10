export const ABSORB_SETTINGS_VERSIONS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS "absorb_settings_versions" (
  "id" serial PRIMARY KEY,
  "user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE CASCADE,
  "settings" jsonb NOT NULL,
  "device_name" text,
  "device_platform" text,
  "app_version" text,
  "bytes" integer NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "absorb_settings_versions_user_created_idx"
  ON "absorb_settings_versions" ("user_id", "created_at" DESC, "id" DESC);
`;
