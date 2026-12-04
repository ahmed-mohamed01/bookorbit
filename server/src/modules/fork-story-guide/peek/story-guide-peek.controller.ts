import { Body, Controller, HttpCode, HttpStatus, Param, ParseIntPipe, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { ForkStoryGuidePeekResponse } from '@bookorbit/types';

import { InteractiveOnly } from '../../../common/decorators/api-key-policy.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../../common/types/request-user';
import { StoryGuidePeekRequestDto } from './story-guide-peek.dto';
import { StoryGuidePeekService } from './story-guide-peek.service';

@Controller('story-guide-content/files/:fileId')
@InteractiveOnly()
export class StoryGuidePeekController {
  constructor(private readonly peek: StoryGuidePeekService) {}

  /** Reader targets for the places in a fact info box; a read, posted only to carry the places. */
  @Post('peek')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  resolve(
    @Param('fileId', ParseIntPipe) fileId: number,
    @Body() body: StoryGuidePeekRequestDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ForkStoryGuidePeekResponse> {
    return this.peek.resolve(fileId, body.places, user);
  }
}
