import { normalizeAudibleDomain } from '../common/utils/metadata-provider-hosts.utils';
import type { LibraryBooksRepository } from '../modules/recommendations/candidates/library-books.repository';
import { LibraryListsService, listId, unitsOf, type DueList } from '../modules/recommendations/candidates/library-lists.service';
import { mainLanguage, type LibraryVolume } from '../modules/recommendations/candidates/library-units';
import type { DiscoverCacheKind } from '../modules/recommendations/discover-cache';
import type { DiscoverStoreRepository } from '../modules/recommendations/discover-store.repository';
import type { DiscoverTitlesService } from '../modules/recommendations/discover-titles.service';
import { workKey } from '../modules/recommendations/pipeline/work-identity';
import type { ReaderPast } from './replay-folds';
import type { SavedAnswers, SavedData } from './replay-saved';

/** The saved answers, with what the fill makes of them added in memory. */
function withAdded(answers: SavedAnswers): DiscoverStoreRepository {
  const add = (kind: DiscoverCacheKind, domain: string, key: string, value: unknown) => answers.add(kind, domain, key, JSON.stringify(value));
  return Object.assign(Object.create(answers) as SavedAnswers, {
    set: (kind: DiscoverCacheKind, domain: string, key: string, value: unknown) => Promise.resolve(add(kind, domain, key, value)),
    setMany: (kind: DiscoverCacheKind, domain: string, values: ReadonlyMap<string, unknown>) => {
      for (const [key, value] of values) add(kind, domain, key, value);
      return Promise.resolve();
    },
  }) as unknown as DiscoverStoreRepository;
}

/** The server's library lists, with these volumes as all that the library holds. */
export function libraryLists({ answers, config }: SavedData, titles: DiscoverTitlesService, volumes: readonly LibraryVolume[]): LibraryListsService {
  const library = {
    pages: async function* () {
      yield await Promise.resolve([...volumes]);
    },
  };
  return new LibraryListsService(
    library as unknown as LibraryBooksRepository,
    {} as never,
    titles,
    withAdded(answers),
    { getConfig: () => Promise.resolve(config) } as never,
    { findByIdWithPermissions: (id: number) => Promise.resolve({ id, contentFilters: null } as never) },
    { findAccessibleLibraryIds: () => Promise.resolve([]) },
  );
}

/** What the library held of the reader's own books at the time. The rest of it was not begun yet, or is hidden. */
export function volumesOf(library: readonly LibraryVolume[], { rows }: ReaderPast): LibraryVolume[] {
  const own = new Set(rows.map(workKey));
  return library.filter((volume) => own.has(workKey(volume)));
}

/** Makes the lists the background fill would have, from the saved answers. */
export async function fillLibrary(
  saved: SavedData,
  titles: DiscoverTitlesService,
  books: Parameters<typeof unitsOf>[3],
): Promise<{ units: number; made: number }> {
  const { reader, library, config } = saved;
  const service = libraryLists(saved, titles, library);
  const units = unitsOf(library, reader.rows, reader.liked, books);
  const language = mainLanguage(units);
  const wanted = units.map((unit): DueList => ({ id: listId(unit, language), unit, language, likedBy: [] }));
  const region = normalizeAudibleDomain(config.audible.domain);
  let made = 0;
  for (const list of await service.due(wanted, region, Date.now())) if (await service.lookUp(list, region)) made++;
  return { units: units.length, made };
}
