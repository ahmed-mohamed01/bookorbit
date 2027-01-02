import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  openStreamingEpub: vi.fn<(bookId: number, fileId: number) => Promise<unknown>>(),
  createWriter: vi.fn<(fileId: number, trackingEnabled: boolean) => unknown>(),
  registerChapters: vi.fn<(source: unknown) => () => void>(),
}))

vi.mock('@/features/reader/epub/foliate-loader', () => ({
  loadFoliate: () => Promise.resolve(),
  openStreamingEpub: mocks.openStreamingEpub,
}))
vi.mock('@/features/reader/shared/lib/progress-writer', () => ({ createNarrationProgressWriter: mocks.createWriter }))
vi.mock('../composables/useNarrationChapters', () => ({ registerNarrationChapters: mocks.registerChapters }))

import { openHeadlessNarration } from './headless-narration'

const book = { bookId: 1, bookFileId: 2, title: 'Book', author: null, coverUrl: null, totalChapters: 3 }
const open = (trackingEnabled = true) => openHeadlessNarration(book, vi.fn<() => void>(), trackingEnabled)

describe('openHeadlessNarration', () => {
  const mediaOverlay = {}
  const destroy = vi.fn<() => void>()
  const unregister = vi.fn<() => void>()
  const writer = {
    load: vi.fn<() => Promise<void>>(),
    setMediaOverlayProgress: vi.fn<(fragment: string, section: number) => void>(),
    flush: vi.fn<() => void>(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.openStreamingEpub.mockResolvedValue({ book: { getMediaOverlay: () => mediaOverlay, destroy }, info: {} })
    mocks.createWriter.mockReturnValue(writer)
    mocks.registerChapters.mockReturnValue(unregister)
    writer.load.mockResolvedValue(undefined)
  })

  it('destroys a book with no narration and says so', async () => {
    mocks.openStreamingEpub.mockResolvedValue({ book: { destroy }, info: {} })
    await expect(open()).rejects.toThrow('narration')
    expect(destroy).toHaveBeenCalledOnce()
    expect(mocks.createWriter).not.toHaveBeenCalled()
  })

  it('destroys the book when its progress cannot be loaded', async () => {
    writer.load.mockRejectedValue(new Error('offline'))
    await expect(open()).rejects.toThrow('offline')
    expect(destroy).toHaveBeenCalledOnce()
    expect(mocks.registerChapters).not.toHaveBeenCalled()
  })

  it('keeps the book until released, then drops its chapters and destroys it', async () => {
    const opened = await open()
    expect(opened.mediaOverlay).toBe(mediaOverlay)
    opened.sink.saveProgress('c1.xhtml#s1', 1)
    expect(writer.setMediaOverlayProgress).toHaveBeenCalledWith('c1.xhtml#s1', 1)
    expect(unregister).not.toHaveBeenCalled()
    expect(destroy).not.toHaveBeenCalled()

    opened.sink.release()
    expect(unregister).toHaveBeenCalledOnce()
    expect(destroy).toHaveBeenCalledOnce()
  })

  it.each([true, false])('passes trackingEnabled=%s on to the progress writer', async (trackingEnabled) => {
    await open(trackingEnabled)
    expect(mocks.createWriter).toHaveBeenCalledWith(2, trackingEnabled)
  })
})
