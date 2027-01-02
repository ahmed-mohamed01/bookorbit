import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TtsCurrentBook } from '../lib/tts-state'

const savePosition = vi.hoisted(() => vi.fn<() => Promise<void>>().mockResolvedValue(undefined))
vi.mock('../api/tts.api', () => ({ savePosition }))

import { useTtsPlayer } from './useTtsPlayer'

const book: TtsCurrentBook = { bookId: 1, bookFileId: 10, title: 'Test Book', author: null, coverUrl: null, totalChapters: 3 }

async function speakAndStop(current: TtsCurrentBook) {
  const player = useTtsPlayer()
  void player.startPlayback(current, 'kokoro', 'heart', 1, () => new Promise<string[]>(() => {}), 2, 4)
  player.stopPlayback()
  await vi.waitFor(() => expect(player.isActive.value).toBe(false))
}

describe("the voice's saved place", () => {
  afterEach(() => savePosition.mockClear())

  it('is kept while the book is read', async () => {
    await speakAndStop({ ...book, isTracked: () => true })
    expect(savePosition).toHaveBeenCalledWith(10, { cfi: 'tts:2:4', chapterIndex: 2 })
  })

  it('is left alone by a peek', async () => {
    await speakAndStop({ ...book, isTracked: () => false })
    expect(savePosition).not.toHaveBeenCalled()
  })
})
