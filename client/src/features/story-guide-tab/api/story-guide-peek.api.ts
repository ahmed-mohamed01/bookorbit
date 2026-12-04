import type { ForkStoryGuidePeekPlace, ForkStoryGuidePeekResponse, ForkStoryGuidePeekTarget } from '@bookorbit/types'
import { api } from '@/lib/api'
import { apiError } from '@/lib/api-json'

export async function fetchStoryGuidePeek(fileId: number, places: ForkStoryGuidePeekPlace[]): Promise<(ForkStoryGuidePeekTarget | null)[]> {
  const response = await api(`/api/v1/story-guide-content/files/${fileId}/peek`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ places }),
  })
  if (!response.ok) throw await apiError(response, 'book.detail.storyGuide.failed.load')
  return ((await response.json()) as ForkStoryGuidePeekResponse).targets
}
