import type { Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { DiscoverSourceError, toSourceError } from '../providers/discover-source';
import type { ParsedList } from './list-book';

interface SearchRequest {
  event: string;
  source: string;
  fields: string;
}

/** Runs and logs one list request. A page that cannot be read fails, so it is never taken for an empty list. */
export async function requestLists(logger: Logger, options: SearchRequest, request: () => Promise<ParsedList[] | null>): Promise<ParsedList[]> {
  return requestSearch(logger, options, async () => {
    const value = await request();
    if (!value) throw new DiscoverSourceError(`${options.source} returned a page that could not be read`, 'lookup');
    const books = value.reduce((total, list) => total + list.books.length, 0);
    return { value, outcome: `lists=${value.length} books=${books}` };
  });
}

export async function requestSearch<T>(
  logger: Logger,
  { event, source, fields }: SearchRequest,
  request: () => Promise<{ value: T; outcome: string }>,
): Promise<T> {
  const started = Date.now();
  logger.debug(`[${event}] [start] ${fields} - ${source} request started`);
  try {
    const { value, outcome } = await request();
    logger.debug(`[${event}] [end] ${fields} durationMs=${Date.now() - started} ${outcome} - ${source} request completed`);
    return value;
  } catch (error) {
    const failure = toSourceError(source, error);
    logger.warn(
      `[${event}] [fail] ${fields} durationMs=${Date.now() - started} errorClass=${failure.name} error="${sanitizeLogValue(failure.message)}" - ${source} request failed`,
    );
    throw failure;
  }
}
