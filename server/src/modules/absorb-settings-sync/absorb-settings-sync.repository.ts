import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;

export const ABSORB_SETTINGS_CATEGORY = 'absorb_settings';

@Injectable()
export class AbsorbSettingsSyncRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  listStored() {
    const { userPreferences, users } = schema;
    return this.db
      .select({
        userId: users.id,
        username: users.username,
        name: users.name,
        updatedAt: userPreferences.updatedAt,
        bytes: sql<number>`octet_length(${userPreferences.data}::text)::int`,
      })
      .from(userPreferences)
      .innerJoin(users, eq(users.id, userPreferences.userId))
      .where(eq(userPreferences.category, ABSORB_SETTINGS_CATEGORY))
      .orderBy(desc(userPreferences.updatedAt));
  }

  async deleteAll(): Promise<number> {
    const rows = await this.db
      .delete(schema.userPreferences)
      .where(eq(schema.userPreferences.category, ABSORB_SETTINGS_CATEGORY))
      .returning({ id: schema.userPreferences.id });
    return rows.length;
  }

  async deleteForUser(userId: number): Promise<number> {
    const rows = await this.db
      .delete(schema.userPreferences)
      .where(and(eq(schema.userPreferences.userId, userId), eq(schema.userPreferences.category, ABSORB_SETTINGS_CATEGORY)))
      .returning({ id: schema.userPreferences.id });
    return rows.length;
  }
}
