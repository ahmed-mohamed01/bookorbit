import type { TtsPlaybackState } from '@bookorbit/types'

export interface TtsCurrentBook {
  bookId: number
  bookFileId: number
  title: string
  author: string | null
  coverUrl: string | null
  totalChapters: number
  /** False while the book is only peeked at, which leaves the voice's saved place alone. */
  isTracked?: () => boolean
}

export interface TtsPlayerState {
  playbackState: TtsPlaybackState
  currentBook: TtsCurrentBook | null
  currentBlockIndex: number
  currentChapterIndex: number
  speed: number
  error: string | null
}
