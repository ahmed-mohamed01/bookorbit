import { Permission } from '@bookorbit/types';
import type { ContentFilterRules, UserSettings } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { resolveTimeZone } from '../../common/utils/timezone.utils';
import type { LibraryService } from '../library/library.service';
import type { AbsBookSelection } from './audiobookshelf.repository';
import type { AudiobookshelfBookState, AudiobookshelfUserSetting } from './schema/audiobookshelf.schema';

/**
 * True when a resolved user is allowed to run an Audiobookshelf sync: active, and either a superuser
 * or holding the AudiobookshelfSync permission. Callers resolve the user (findByIdWithPermissions)
 * and handle the not-found/null case themselves, then gate on this predicate.
 */
export function isEligibleSyncUser(user: RequestUser): boolean {
  if (!user.active) return false;
  return user.isSuperuser || user.permissions.includes(Permission.AudiobookshelfSync);
}

/**
 * True when a user's settings are complete enough to sync: a server URL and an API token. Which books
 * sync is a separate choice (`bookSelection`), so nothing here depends on it. Callers that must reject
 * an incomplete config throw their own error guarded by this.
 */
export function isAbsConnected(settings: Pick<AudiobookshelfUserSetting, 'serverUrl' | 'apiToken'> | null | undefined): boolean {
  return Boolean(settings?.serverUrl && settings.apiToken);
}

/** Whether sync may start without the user asking: connected, and the token was not refused last time. */
export function canSyncUnattended(
  settings: Pick<AudiobookshelfUserSetting, 'serverUrl' | 'apiToken' | 'tokenRejectedAt'> | null | undefined,
): boolean {
  return isAbsConnected(settings) && settings?.tokenRejectedAt == null;
}

/** The books an account syncs: all but the excluded ones, or only those turned on one by one. */
export function bookSelection(settings: Pick<AudiobookshelfUserSetting, 'enabled'>): AbsBookSelection {
  return settings.enabled ? 'not_excluded' : 'included';
}

type BookSwitches = Pick<AudiobookshelfBookState, 'syncExcluded' | 'syncIncluded'>;

/** The same rule the repository applies in SQL, for a row already in hand. */
export function isBookSyncOn(settings: Pick<AudiobookshelfUserSetting, 'enabled'>, book: BookSwitches): boolean {
  return !book.syncExcluded && (settings.enabled || book.syncIncluded);
}

/** What a book's switch changes: which list it writes to depends on which books the account syncs. */
export function bookSwitchPatch(settings: Pick<AudiobookshelfUserSetting, 'enabled'>, on: boolean): Partial<BookSwitches> {
  if (settings.enabled) return { syncExcluded: !on };
  return on ? { syncExcluded: false, syncIncluded: true } : { syncIncluded: false };
}

/**
 * Standard log descriptor for a caught error: the concrete constructor name and a sanitized message,
 * matching the `errorClass=... error="..."` fields used across the ABS `[fail]` log lines.
 */
export function describeError(err: unknown): { errorClass: string; error: string } {
  const errorClass = err instanceof Error ? err.constructor.name : 'Error';
  const error = sanitizeLogValue(err instanceof Error ? err.message : String(err));
  return { errorClass, error };
}

/**
 * The book-access scope for a resolved user: the libraries they can see and, for non-superusers, the
 * content filters to apply. Superusers get no filters (undefined).
 */
export async function buildBookAccessScope(
  user: RequestUser,
  libraryService: LibraryService,
): Promise<{ libraryIds: number[]; contentFilters?: ContentFilterRules }> {
  return {
    libraryIds: await libraryService.findAccessibleLibraryIds(user),
    contentFilters: user.isSuperuser ? undefined : user.contentFilters,
  };
}

/** The user's configured IANA time zone, falling back to UTC. */
export function resolveUserTimeZone(user: RequestUser): string {
  return resolveTimeZone((user.settings as unknown as UserSettings | undefined)?.timezone, 'UTC');
}
