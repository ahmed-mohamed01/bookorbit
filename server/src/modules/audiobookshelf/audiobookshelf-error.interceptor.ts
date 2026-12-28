import { BadGatewayException, Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { catchError, throwError, type Observable } from 'rxjs';

import { AudiobookshelfApiError } from './audiobookshelf-client.service';

/**
 * Says what went wrong on the Audiobookshelf side, where a bare error would read "Internal server
 * error". Always a 502: passing on a 401 would sign the reader out of BookOrbit.
 */
@Injectable()
export class AudiobookshelfErrorInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((error: unknown) => {
        if (!(error instanceof AudiobookshelfApiError)) return throwError(() => error);
        const refused = error.status === 401 || error.status === 403;
        return throwError(() => new BadGatewayException(refused ? 'Audiobookshelf refused the API token' : error.message));
      }),
    );
  }
}
