import { beforeAll, describe, expect, it } from 'vitest'
import type { StoryGuideStatus } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { jobReasonText } from '@/features/jobs/lib/job-copy'
import { storyGuideCardView } from './story-guide-card-view'
import { storyGuidePresentation, storyGuideReaderView } from './story-guide-presentation'

const FAILED: StoryGuideStatus = {
  fileId: 812,
  textKey: 'a'.repeat(64),
  canManage: true,
  build: { allowed: true },
  guide: null,
  job: { kind: 'build', state: 'failed', reason: 'thinking-limit' },
  estimate: { words: 98_000, minutes: 13, cost: 0.17 },
}

describe('thinking-limit failure', () => {
  beforeAll(() => {
    activateI18nLocale('en')
  })

  it('names the cause on the Story Guide card and points admins at the AI settings', () => {
    const presentation = storyGuidePresentation({ status: FAILED, bookId: 7, managesSettings: true, stillTheCase: false })
    expect(presentation.rows).toContainEqual(expect.objectContaining({ notice: { kind: 'thinkingLimit' }, settingsHint: true }))
    const view = storyGuideCardView({ presentation, status: FAILED, reader: storyGuideReaderView(FAILED), now: new Date('2026-12-19T10:00:00') })
    expect(view.why).toBe('AI spent its reply thinking')
    expect(view.detail).toBe(
      "The AI model spent its whole reply thinking and never answered. Lower the Careful model's effort in AI settings or choose another model, then dismiss this and build again.",
    )
  })

  it('words the reason in the Jobs area', () => {
    const item = {
      type: 'story-guide',
      shape: 'job',
      kind: null,
      status: 'failed',
      reason: 'thinking-limit',
      phase: null,
      position: null,
      done: null,
      total: null,
      extra: null,
      subject: { label: null, byline: null, url: null, image: null },
    } as const
    expect(jobReasonText(item)).toBe(
      'The AI model spent its whole reply thinking. Lower its effort or choose another model, then dismiss it and build again.',
    )
  })
})
