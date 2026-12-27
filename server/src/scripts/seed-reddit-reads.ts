import { drizzle } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';

import { discoverRedditReads } from '../modules/recommendations/schema/discover.schema';
import { redditReadMonth } from '../modules/recommendations/threads/reddit-reads.repository';

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL ?? '';
  const url = URL.parse(connectionString);
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    url.search ||
    url.hash ||
    !/^\/[a-z0-9_-]*(?:replay|e2e|test)[a-z0-9_-]*$/i.test(url.pathname)
  ) {
    console.error('DATABASE_URL must end with a database name containing replay, e2e, or test.');
    process.exitCode = 1;
    return;
  }

  const count = process.argv[2] ?? '';
  const reads = Number(count);
  if (!/^[0-9]+$/.test(count) || reads > 2_147_483_647) {
    console.error('Usage: tsx src/scripts/seed-reddit-reads.ts <nonnegative read count>');
    process.exitCode = 1;
    return;
  }

  const client = new Client({ connectionString });
  const month = redditReadMonth();
  try {
    await client.connect();
    await drizzle(client)
      .insert(discoverRedditReads)
      .values({ month, reads })
      .onConflictDoUpdate({ target: discoverRedditReads.month, set: { reads, updatedAt: new Date() } });
    console.log(`Seeded ${reads} Reddit reads for ${month}.`);
  } finally {
    await client.end();
  }
}

void main().catch(() => {
  console.error('Could not seed Reddit reads. Check the test database connection and Discover schema bootstrap.');
  process.exitCode = 1;
});
