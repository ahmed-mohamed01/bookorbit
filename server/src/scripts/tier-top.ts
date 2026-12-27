import { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';

import { LibraryScopeRepository } from '../common/library-scope/library-scope.repository';
import { LibraryScopeService } from '../common/library-scope/library-scope.service';
import { AuthenticationPolicyService } from '../common/services/authentication-policy.service';
import * as schema from '../db/schema';
import { DiscoverOwnershipRepository } from '../modules/recommendations/discover-ownership.repository';
import { DiscoverReadingRepository } from '../modules/recommendations/discover-reading.repository';
import { DiscoverStoreRepository } from '../modules/recommendations/discover-store.repository';
import { MAX_LIKED_SEEDS } from '../modules/recommendations/discover.constants';
import { discoverListsConfig } from '../modules/recommendations/lists/list.config';
import { ReaderStateRepository } from '../modules/recommendations/reader-state/reader-state.repository';
import { TierImportService } from '../modules/recommendations/tiers/tier-import.service';
import { TierStoreRepository } from '../modules/recommendations/tiers/tier-store.repository';
import { TierSuggestionsService } from '../modules/recommendations/tiers/tier-suggestions.service';
import { UserRepository } from '../modules/user/user.repository';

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

  const userId = Number(process.argv[2]);
  if (!Number.isInteger(userId) || userId < 1 || userId > 2_147_483_647) {
    console.error('Usage: tsx src/scripts/tier-top.ts <userId>');
    process.exitCode = 1;
    return;
  }

  const client = new Client({ connectionString, options: '-c default_transaction_read_only=on' });
  try {
    await client.connect();
    const db = drizzle(client, { schema });
    const plainDb = drizzle(client);
    const store = new DiscoverStoreRepository(plainDb);
    const imports = new TierImportService(discoverListsConfig(), new TierStoreRepository(plainDb), store);
    const users = new UserRepository(db, new AuthenticationPolicyService(new ConfigService(), db));
    const libraries = new LibraryScopeService(new LibraryScopeRepository(db));
    const reading = new DiscoverReadingRepository(db);
    const service = new TierSuggestionsService(
      imports,
      new DiscoverOwnershipRepository(db),
      { findAccessibleLibraryIds: (user) => libraries.visibleIds(user) },
      users,
      new ReaderStateRepository(plainDb),
    );
    const [rows, liked, dismissed] = await Promise.all([reading.readingRows(userId), store.likes(userId, MAX_LIKED_SEEDS), store.dismissals(userId)]);
    const result = await service.forReader(userId, rows, liked, dismissed, new Date());
    console.log(`Matched rated series: ${result.matchedRatedSeries}`);
    console.log(`Agreeing readers: ${result.agreeingReaders}`);
    for (const { series, score, base, agreeingHigh, evidence } of result.suggestions) {
      const reason = evidence.reason;
      const text = reason ? ` | Readers who rank ${reason.first} and ${reason.second} highly also rank this highly` : '';
      console.log(`${series.title} | score=${score.toFixed(4)} | base=${base.toFixed(4)} | agreeing S/A=${agreeingHigh}${text}`);
    }
  } finally {
    await client.end();
  }
}

void main().catch(() => {
  console.error('Could not score tier suggestions. Check the test database connection and Discover schema bootstrap.');
  process.exitCode = 1;
});
