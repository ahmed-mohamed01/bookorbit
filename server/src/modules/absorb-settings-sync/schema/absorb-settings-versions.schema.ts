import { integer, jsonb, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';

export const absorbSettingsVersions = pgTable('absorb_settings_versions', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').notNull(),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull(),
  deviceName: text('device_name'),
  devicePlatform: text('device_platform'),
  appVersion: text('app_version'),
  bytes: integer('bytes').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
