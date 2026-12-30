import { IsBoolean, IsInt, Max, Min, ValidateIf } from 'class-validator';

import { REDDIT_BOOKS_PER_DAY_MAX } from '../reviews/review-fetch-settings.service';

export class DiscoverReviewFetchingDto {
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  goodreadsReviews?: boolean;

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsBoolean()
  restartGoodreads?: boolean;

  @ValidateIf((_object, value: unknown) => value !== undefined && value !== null)
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  redditReadsPerMonth?: number | null;

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(REDDIT_BOOKS_PER_DAY_MAX)
  redditBooksPerDay?: number;
}
