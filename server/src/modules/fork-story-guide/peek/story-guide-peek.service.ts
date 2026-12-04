import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { ForkStoryGuidePeekPlace, ForkStoryGuidePeekResponse, ForkStoryGuidePeekTarget } from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { BookService } from '../../book/book.service';
import { EpubDomService } from '../../position-converter/epub-dom.service';
import { peekCfi } from './story-guide-peek.core';
import { StoryGuidePeekRepository, type PeekFileRow } from './story-guide-peek.repository';

const EVENT = 'story_guide.peek';
/**
 * The reader's CFIs index foliate sections, which match the converter's DOM only for plain EPUB: for
 * KEPUB the converter strips the Kobo span wrappers, so its CFIs would point at the wrong nodes.
 */
const MAPPED_FORMATS = new Set(['epub']);

type MappedFile = PeekFileRow & { format: string };

@Injectable()
export class StoryGuidePeekService {
  private readonly logger = new Logger(StoryGuidePeekService.name);

  constructor(
    private readonly books: BookService,
    private readonly epubDom: EpubDomService,
    private readonly repo: StoryGuidePeekRepository,
  ) {}

  async resolve(fileId: number, places: ForkStoryGuidePeekPlace[], user: RequestUser): Promise<ForkStoryGuidePeekResponse> {
    const startedAt = Date.now();
    const context = `fileId=${fileId} userId=${user.id}`;
    this.logger.log(`[${EVENT}] [start] ${context} places=${places.length} - story guide peek started`);
    try {
      const source = await this.books.verifyFileAccess(fileId, user);
      const files = new Map<number | undefined, Promise<MappedFile[]>>([
        [undefined, Promise.resolve(mapped([{ fileId, bookId: source.bookId, format: source.format }]))],
      ]);
      const filesFor = (book?: number) => {
        if (!files.has(book)) files.set(book, this.seriesFiles(fileId, book!, user));
        return files.get(book)!;
      };
      const targets: (ForkStoryGuidePeekTarget | null)[] = [];
      for (const place of places) targets.push(await this.target(await filesFor(place.book), place));
      const exact = targets.filter((target) => target?.precision === 'exact').length;
      const chapter = targets.filter((target) => target?.precision === 'chapter').length;
      this.logger.log(
        `[${EVENT}] [end] ${context} places=${places.length} durationMs=${Date.now() - startedAt} exact=${exact} chapter=${chapter} unresolved=${places.length - exact - chapter} - story guide peek completed`,
      );
      return { targets };
    } catch (error) {
      const errorClass = error instanceof Error ? sanitizeLogValue(error.name) : 'Error';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[${EVENT}] [fail] ${context} places=${places.length} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - story guide peek failed`,
      );
      throw error;
    }
  }

  /** The mapped files, lowest book first, that built `position` in this guide's lineage and that the user can open. */
  private async seriesFiles(fileId: number, position: number, user: RequestUser): Promise<MappedFile[]> {
    const open: MappedFile[] = [];
    for (const file of mapped(await this.repo.lineageFiles(fileId, position))) {
      try {
        await this.books.verifyFileAccess(file.fileId, user);
        open.push(file);
      } catch (error) {
        if (!(error instanceof NotFoundException || error instanceof ForbiddenException)) throw error;
      }
    }
    return open;
  }

  /** The place in the first file whose section loads and maps, so a missing copy falls through to the next. */
  private async target(files: MappedFile[], place: ForkStoryGuidePeekPlace): Promise<ForkStoryGuidePeekTarget | null> {
    for (const file of files) {
      const doc = await this.epubDom.getChapter(file.fileId, place.s);
      const at = doc && peekCfi(doc, place);
      if (at) return { bookId: file.bookId, fileId: file.fileId, format: file.format, ...at };
    }
    return null;
  }
}

function mapped(files: PeekFileRow[]): MappedFile[] {
  return files.filter((file): file is MappedFile => file.format !== null && MAPPED_FORMATS.has(file.format));
}
