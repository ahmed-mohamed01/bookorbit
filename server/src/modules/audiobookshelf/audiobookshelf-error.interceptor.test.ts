import { BadGatewayException, NotFoundException, type ExecutionContext } from '@nestjs/common';
import { lastValueFrom, throwError } from 'rxjs';

import { AudiobookshelfApiError } from './audiobookshelf-client.service';
import { AudiobookshelfErrorInterceptor } from './audiobookshelf-error.interceptor';

function run(error: Error): Promise<unknown> {
  return lastValueFrom(new AudiobookshelfErrorInterceptor().intercept({} as ExecutionContext, { handle: () => throwError(() => error) }));
}

describe('AudiobookshelfErrorInterceptor', () => {
  it.each([401, 403])('names a refused token on a %i, without passing the status on', async (status) => {
    const failure = run(new AudiobookshelfApiError(`Audiobookshelf API returned status ${status}`, 'http', status));
    await expect(failure).rejects.toThrow(new BadGatewayException('Audiobookshelf refused the API token'));
  });

  it('passes on what went wrong with the server', async () => {
    const failure = run(new AudiobookshelfApiError('Could not reach the Audiobookshelf server', 'network'));
    await expect(failure).rejects.toThrow(new BadGatewayException('Could not reach the Audiobookshelf server'));
  });

  it('leaves every other error alone', async () => {
    const error = new NotFoundException('Audiobookshelf item not found');
    await expect(run(error)).rejects.toBe(error);
  });
});
