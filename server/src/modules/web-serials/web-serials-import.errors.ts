import { ForbiddenException } from '@nestjs/common';
import { WebSerialErrorCode } from '@bookorbit/types';
import { codedError } from './web-serials-error.utils';

/** The Library Dock already holds this book; the unit counts as imported under the existing book. */
export class DuplicateBookError extends Error {
  constructor(readonly bookId: number) {
    super('This book is already in the library');
  }
}

/** Whoever owns the download can no longer add books to its library, so none of its units may be filed. */
export class LibraryAccessLostError extends ForbiddenException {
  constructor() {
    super(codedError('The owner of this download can no longer add books to this library.', WebSerialErrorCode.LibraryAccessLost));
  }
}

/** A failure while filing the downloaded file locally, as opposed to fetching it from the engine. */
export class ImportStageError extends Error {
  constructor(
    message: string,
    readonly original: unknown,
  ) {
    super(message);
  }
}
