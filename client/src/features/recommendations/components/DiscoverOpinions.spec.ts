import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { shallowRef } from 'vue'
import type { DiscoverCriticReview, DiscoverOpinionsResponse, DiscoverReaderReview, DiscoverReddit, DiscoverSiteReview } from '@bookorbit/types'
import { pick } from '../__tests__/fixtures'

const mocks = vi.hoisted(() => ({ api: vi.fn<(path: string) => Promise<Response>>() }))
const user = shallowRef<{ id: number } | null>(null)
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/lib/api', async (original) => ({ ...(await original<object>()), api: mocks.api }))

import DiscoverOpinions from './DiscoverOpinions.vue'
import { criticLean } from '../composables/useDiscoverOpinions'

const none: DiscoverOpinionsResponse = { audible: null, critics: [], summary: null, summaryState: 'nothing' }
const audibleRating = { rating: 4.6, count: 100, url: 'https://www.audible.com/pd/nova' }
const readers = { positive: 91, mixed: 6, negative: 3, count: 100 }
const long = 'A long review that runs on. '.repeat(20)
const guardian: DiscoverCriticReview = {
  source: 'guardian',
  title: 'Reading Nova today',
  url: 'https://www.theguardian.com/books/nova',
  stars: 4,
  publishedAt: '2024-03-13T00:00:00Z',
  excerpt: 'An exuberant survival story.',
  tone: 'positive',
}
const npr: DiscoverCriticReview = {
  source: 'npr',
  title: 'NPR Books We Love 2021',
  url: 'https://apps.npr.org/best-books/#year=2021&book=1',
  byline: 'Jane Doe',
  excerpt: 'A funny, big-hearted space story.',
  stars: null,
  publishedAt: '2021-12-01T00:00:00.000Z',
}
const kirkus: DiscoverCriticReview = {
  source: 'kirkus',
  title: 'Nova',
  url: 'https://www.kirkusreviews.com/book-reviews/samuel-delany/nova/',
  excerpt: 'A dazzling voyage.',
  stars: null,
  publishedAt: '1968-06-01T00:00:00.000Z',
  tone: 'positive',
  starred: true,
}
const bookMarks: DiscoverCriticReview = {
  source: 'bookmarks',
  title: 'Nova',
  url: 'https://bookmarks.reviews/reviews/nova/',
  stars: null,
  publishedAt: '',
  tone: 'mixed',
  quotes: ['The Paper', 'The Post', 'The Times', 'The Globe'].map((outlet, index) => ({ outlet, text: `Words ${index + 1}.` })),
}
const audibleReview = (index: number, extra: Partial<DiscoverReaderReview> = {}): DiscoverReaderReview => ({
  source: 'audible',
  kind: 'helpful',
  title: `Audible ${index}`,
  body: 'Short.',
  rating: 5,
  story: 4,
  performance: 5,
  submittedAt: '2021-05-10T12:00:00.000Z',
  ...extra,
})
const siteReview = (source: DiscoverSiteReview['source'], id: string, extra: Partial<DiscoverSiteReview> = {}): DiscoverSiteReview => ({
  source,
  id,
  body: `${source} words ${id}`,
  rating: 4,
  likes: 1,
  ...extra,
})
const comment = (id: string, text = `Comment ${id}`) => ({ id, text, score: 12 })
const thread = (id: string, extra = {}) => ({
  id,
  title: `Thread ${id}`,
  subreddit: 'Fantasy',
  url: `https://www.reddit.com/r/Fantasy/comments/${id}/`,
  score: 214,
  lean: 'recommend' as const,
  comments: [comment(`${id}-1`), comment(`${id}-2`)],
  ...extra,
})
const reddit: DiscoverReddit = {
  summary: 'Suggested for calm mysteries.',
  threads: [thread('t1'), thread('t2', { lean: 'warn', comments: [comment('t2-1')] })],
  otherComments: [comment('old')],
  alsoLiked: [{ book: pick('salt', { title: 'Salt and Clockwork', authors: ['I. Marlow'] }), threads: 5 }],
}
const points = [
  'Plot and pacing: Slow, then fast.',
  'Characters: A stubborn keeper.',
  'Writing: Warm and plain.',
  'Who it suits: Calm readers.',
  'Narration: Clear voices.',
]
const full: DiscoverOpinionsResponse = {
  audible: audibleRating,
  readers,
  critics: [guardian, npr, kirkus, bookMarks],
  criticTone: { positive: 2, mixed: 1, negative: 0 },
  reviews: [audibleReview(1)],
  siteReviews: [siteReview('hardcover', 'h1'), siteReview('goodreads', 'g1', { rating: 2 })],
  siteRatings: [
    { source: 'hardcover', rating: 4.3, count: 10 },
    { source: 'amazon', rating: 4.5, count: null },
  ],
  reddit,
  summary: { points, audibleReviews: 1, criticReviews: 4, sources: { audible: 40, hardcover: 28, goodreads: 26, reddit: 6, critics: 4 } },
  summaryState: 'ready',
}

let wrapper: VueWrapper | undefined
/** jsdom lays nothing out, so a text counts as cut when it is long and clamped. */
let heights: { mockRestore: () => void } | undefined

async function show(reply: DiscoverOpinionsResponse | ((path: string) => Promise<Response>), active = true) {
  mocks.api.mockImplementation(typeof reply === 'function' ? reply : async () => Response.json(reply))
  wrapper = mount(DiscoverOpinions, {
    attachTo: document.body,
    props: { book: pick('nova', { title: 'Nova', authors: ['Samuel Delany'] }), active },
    global: { stubs: { BookCoverPlaceholder: true } },
  })
  await flushPromises()
  return wrapper
}
const button = (within: Pick<DOMWrapper<Element>, 'findAll'>, text: string) => {
  const match = within.findAll('button').find((el) => el.text() === text)
  if (!match) throw new Error(`Button not found: ${text}`)
  return match
}
const labels = (within: Pick<DOMWrapper<Element>, 'findAll'>) => within.findAll('button').map((el) => el.text())
const sources = (page: VueWrapper) => page.findAll('[data-source]').map((el) => el.text())
const reviews = (page: VueWrapper) => page.findAll('[data-review]').map((el) => el.attributes('data-review'))
const critic = (page: VueWrapper, source: string) => page.get(`[data-critic="${source}"]`)

beforeEach(() => {
  user.value = null
  user.value = { id: 1 }
  heights = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return (this.textContent?.length ?? 0) > 200 ? 200 : 0
  })
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  heights?.mockRestore()
  vi.clearAllMocks()
})

describe('AI summary', () => {
  it('opens on three points and the count of sources, then shows every point, who it is from and Less', async () => {
    const page = await show(full)
    const summary = page.get('[data-opinions="summary"]')
    expect(summary.text()).toContain('Mostly positive')
    expect(summary.text()).toContain('90% positive')
    expect(summary.text()).toContain('From 104 reviews on 5 sources')
    expect(summary.findAll('li')).toHaveLength(3)
    expect(summary.text()).not.toContain('Narration')
    await button(summary, 'More').trigger('click')
    expect(summary.findAll('li')).toHaveLength(5)
    expect(summary.findAll('li').at(-1)?.text()).toMatch(/^Narration: Clear voices\.\s*Audible only$/)
    expect(summary.findAll('dl > div').map((row) => row.text())).toEqual([
      'Audible40 reviews',
      'Hardcover28 reviews',
      'Goodreads26 reviews',
      'Reddit6 comments',
      'Critics4 reviews',
    ])
    await button(summary, 'Less').trigger('click')
    expect(summary.findAll('li')).toHaveLength(3)
  })

  it('has no More when an older, short summary hides nothing', async () => {
    const page = await show({
      ...none,
      audible: audibleRating,
      summaryState: 'ready',
      summary: { points: ['Plot: Good.'], audibleReviews: 8, criticReviews: 2 },
    })
    const summary = page.get('[data-opinions="summary"]')
    expect(summary.text()).toContain('From 8 Audible reviews and 2 critic reviews')
    expect(labels(summary)).toEqual([])
  })

  it('asks for a summary only once on show, holding its place meanwhile', async () => {
    let write!: (response: Response) => void
    const page = await show(
      (path) =>
        path.endsWith('&summary=skip')
          ? Promise.resolve(Response.json({ ...full, summary: null, summaryState: 'deferred' }))
          : new Promise((done) => {
              write = done
            }),
      false,
    )
    expect(mocks.api).toHaveBeenCalledTimes(1)
    // The Guardian's tone comes with the summary; its place is held, so the stars do not slide.
    const toneRoom = () => critic(page, 'guardian').find('.min-w-14').exists()
    expect(toneRoom()).toBe(true)
    await page.setProps({ active: true })
    expect(mocks.api).toHaveBeenCalledTimes(2)
    expect(page.get('[role="status"]').text()).toBe('Summarizing reviews…')
    expect(page.find('[data-opinions="summary"] .min-h-\\[8\\.625rem\\]').exists()).toBe(true)
    write(Response.json(full))
    await flushPromises()
    expect(toneRoom()).toBe(true)
    expect(page.text()).toContain('Slow, then fast.')
    expect(page.find('[data-opinions="summary"] .min-h-\\[8\\.625rem\\]').exists()).toBe(true)
  })

  it('tells the lean of one or two critics alone in words, with no share or bar', async () => {
    const page = await show({ ...none, critics: [kirkus], criticTone: { positive: 1, mixed: 0, negative: 0 } })
    const summary = page.get('[data-opinions="summary"]')
    expect(summary.text()).toContain('Positive')
    expect(summary.text()).not.toContain('100%')
    expect(summary.find('[data-sentiment="bar"]').exists()).toBe(false)
  })

  it('keeps an older summary on show while a new one is written, and when that fails', async () => {
    const older = { points: ['Plot: The old words.'], audibleReviews: 3, criticReviews: 0 }
    const page = await show(async (path) =>
      path.endsWith('&summary=skip') ? Response.json({ ...full, summary: older, summaryState: 'deferred' }) : new Response(null, { status: 502 }),
    )
    expect(page.text()).toContain('The old words.')
    expect(page.find('[role="status"]').exists()).toBe(false)
  })

  it('shows the empty state and explains that there is no saved Goodreads match', async () => {
    const page = await show({ ...none, goodreads: 'unavailable' })
    expect(page.findAll('p').map((line) => line.text())).toEqual(['No reviews found', 'No saved Goodreads page matches this book.'])
  })

  it('shows the Goodreads note alongside reviews from other sources', async () => {
    const page = await show({ ...none, reviews: [audibleReview(1)], goodreads: 'unavailable' })
    expect(page.text()).toContain('No saved Goodreads page matches this book.')
    expect(page.text()).not.toContain('No reviews found')
  })

  it('says when the monthly limit is reached, and what it found when there is nothing', async () => {
    expect((await show({ ...none, summaryState: 'limit' })).text()).toContain('Summary limit reached this month')
    wrapper!.unmount()
    user.value = { id: 2 }
    expect((await show(none)).text()).toBe('No reviews found')
  })
})

describe('Critics', () => {
  it('shows two lines and More; opened, everything held and the way to each site', async () => {
    const page = await show(full)
    expect(page.findAll('a')).toHaveLength(0)
    const card = critic(page, 'guardian')
    expect(card.get('img').attributes('alt')).toBe('The Guardian')
    expect(card.text()).toContain('March 2024')
    expect(card.get('[data-tone]').text()).toBe('Positive')
    expect(card.text()).not.toContain('An exuberant survival story.')
    await button(card, 'More').trigger('click')
    expect(card.text()).toContain('An exuberant survival story.')
    const link = card.get('a')
    expect(link.text()).toBe('Read on The Guardian')
    expect(link.attributes()).toMatchObject({ href: guardian.url, target: '_blank', rel: 'noopener noreferrer' })
    await button(card, 'Less').trigger('click')
    expect(card.find('a').exists()).toBe(false)
  })

  it('credits Kirkus in italics with its star, its closing line unaltered, and NPR with its year and writer', async () => {
    const page = await show(full)
    expect(critic(page, 'kirkus').get('em').text()).toBe('Kirkus Reviews')
    expect(critic(page, 'kirkus').text()).toContain('(starred)')
    expect(critic(page, 'kirkus').text()).toContain('“A dazzling voyage.”')
    const card = critic(page, 'npr')
    expect(card.text()).toContain('2021')
    expect(card.text()).not.toContain('December')
    await button(card, 'More').trigger('click')
    expect(card.text()).toContain('by Jane Doe')
    expect(card.get('a').text()).toBe('Read on NPR')
  })

  it('opens Book Marks to every quote with its outlet', async () => {
    const page = await show(full)
    const card = critic(page, 'bookmarks')
    expect(card.findAll('[data-quote]').map((quote) => quote.text())).toEqual(['“Words 1.” The Paper'])
    expect(card.text()).toContain('3 other outlets')
    await button(card, 'More').trigger('click')
    expect(card.findAll('[data-quote]').map((quote) => quote.text())).toEqual([
      '“Words 1.” The Paper',
      '“Words 2.” The Post',
      '“Words 3.” The Times',
      '“Words 4.” The Globe',
    ])
  })

  it('drops a source it does not know and a review on another site', async () => {
    const page = await show({
      ...none,
      critics: [
        { ...guardian, source: 'nyt' as never },
        { ...guardian, source: 'constructor' as never },
        { ...guardian, url: 'http://www.theguardian.com/books' },
        { ...kirkus, url: 'https://kirkusreviews.com.evil.example/nova/' },
        { ...npr, url: 'https://evil.example/best-books' },
        bookMarks,
      ],
    })
    expect(page.findAll('[data-critic]').map((el) => el.attributes('data-critic'))).toEqual(['bookmarks'])
  })
})

describe('Reviews', () => {
  it('filters by source, each with its rating or its threads, and names the source on every card', async () => {
    const page = await show(full)
    expect(sources(page)).toEqual(['All7', 'Audible4.6', 'Hardcover4.3', 'Goodreads1', 'Reddit2 threads'])
    expect(reviews(page)).toEqual(['audible', 'hardcover', 'goodreads'])
    expect(page.get('[data-review="hardcover"]').text()).toContain('Hardcover')
    expect(page.get('[data-review="audible"]').text()).toContain('Story 4 · Narration 5 · May 2021')
    expect(page.get('[data-rating-only]').text()).toBe('Amazon 4.5, rating only')
    await page.get('[data-source="hardcover"]').trigger('click')
    expect(reviews(page)).toEqual(['hardcover'])
    expect(page.get('[data-reddit]').isVisible()).toBe(false)
    expect(page.find('[data-rating-only]').exists()).toBe(false)
    await page.get('[data-source="reddit"]').trigger('click')
    expect(reviews(page)).toEqual([])
    expect(page.get('[data-reddit]').isVisible()).toBe(true)
  })

  it.each([
    ['Audible', { reviews: [audibleReview(1)] }, ['audible']],
    ['Hardcover', { siteReviews: [siteReview('hardcover', 'h')] }, ['hardcover']],
    ['Goodreads', { siteReviews: [siteReview('goodreads', 'g')] }, ['goodreads']],
    ['Reddit', { reddit }, []],
  ] as const)('shows no filter when only %s has something', async (_name, answer, cards) => {
    const page = await show({ ...none, ...answer } as DiscoverOpinionsResponse)
    expect(sources(page)).toEqual([])
    expect(reviews(page)).toEqual(cards)
  })

  it('keeps the filter in place when a source leaves the page short', async () => {
    const page = await show({ ...none, reviews: [audibleReview(1)], siteReviews: [siteReview('goodreads', '1')] })
    const list = page.get('[data-source]').element.closest('section')!
    const scroller = list.parentElement!
    scroller.style.overflowY = 'auto'
    for (const [name, value] of Object.entries({ scrollHeight: 1500, clientHeight: 800, scrollTop: 600 })) {
      Object.defineProperty(scroller, name, { configurable: true, value })
    }
    Object.defineProperty(list, 'offsetHeight', { configurable: true, value: 900 })
    expect(list.style.minHeight).toBe('')
    await page.get('[data-source="goodreads"]').trigger('click')
    // 100 of its 900 are below the screen and may go.
    expect(list.style.minHeight).toBe('801px')
  })
  it('looks as before on an older server, and drops a site it does not know', async () => {
    const page = await show({ ...none, audible: audibleRating, critics: [guardian], reviews: [audibleReview(1)] })
    expect(sources(page)).toEqual([])
    expect(page.find('[data-reddit]').exists()).toBe(false)
    expect(page.find('[data-rating-only]').exists()).toBe(false)
    wrapper!.unmount()
    user.value = { id: 2 }
    expect(reviews(await show({ ...none, siteReviews: [siteReview('storygraph' as never, 's'), siteReview('goodreads', 'g')] }))).toEqual([
      'goodreads',
    ])
  })

  it('cuts a long review with More and Less, and leaves a short one alone', async () => {
    const page = await show({ ...none, reviews: [audibleReview(1, { body: long }), audibleReview(2)] })
    const [first, second] = page.findAll('[data-review]')
    expect(labels(second!)).toEqual([])
    const text = first!.get('[data-clamp]')
    expect(text.classes()).toContain('line-clamp-3')
    await button(first!, 'More').trigger('click')
    expect(text.classes()).not.toContain('line-clamp-3')
    expect(button(first!, 'Less').attributes('aria-expanded')).toBe('true')
    await button(first!, 'Less').trigger('click')
    expect(text.classes()).toContain('line-clamp-3')
  })

  it('shows six, then more by the step, and says how many are left', async () => {
    const page = await show({ ...none, reviews: Array.from({ length: 30 }, (_, index) => audibleReview(index)) })
    expect(reviews(page)).toHaveLength(6)
    await button(page, 'Show more reviews (24)').trigger('click')
    expect(reviews(page)).toHaveLength(26)
    await button(page, 'Show more reviews (4)').trigger('click')
    expect(reviews(page)).toHaveLength(30)
    await button(page, 'Show fewer reviews').trigger('click')
    expect(reviews(page)).toHaveLength(6)
  })
})

describe('Reddit', () => {
  it('opens its threads, the comments in place and the way to Reddit, and says when a thread warns', async () => {
    const page = await show(full)
    const card = page.get('[data-reddit]')
    expect(card.text()).toContain('Suggested for calm mysteries.')
    expect(card.text()).toContain('4 comments in 2 threads')
    expect(card.find('[data-reddit-thread]').exists()).toBe(false)
    await button(card, 'More').trigger('click')
    expect(card.text()).toContain('Where it’s recommended')
    const [first, second] = card.findAll('[data-reddit-thread]')
    expect(first!.text()).toContain('r/Fantasy · 214 upvotes · 2 comments')
    expect(first!.find('[data-warn]').exists()).toBe(false)
    expect(second!.get('[data-warn]').text()).toContain('Advises against it')
    expect(first!.find('a').exists()).toBe(false)
    await first!.get('button').trigger('click')
    expect(first!.findAll('[data-reddit-comment]').map((el) => el.text())).toEqual(['Comment t1-112', 'Comment t1-212'])
    expect(first!.get('a').attributes()).toMatchObject({ href: 'https://www.reddit.com/r/Fantasy/comments/t1/', rel: 'noopener noreferrer' })
    await first!.get('button').trigger('click')
    expect(first!.find('a').exists()).toBe(false)
    expect(card.text()).toContain('Other comments')
    expect(card.text()).toContain('Comment old')
    await button(card, 'Less').trigger('click')
    expect(card.find('[data-reddit-thread]').exists()).toBe(false)
  })

  it.each([false, true])('uses a mention heading for a neutral thread with recommendation present=%s', async (withRecommendation) => {
    const neutral = thread('neutral', { lean: 'neutral', comments: [comment('mixed', 'The dialogue worked. The ending felt rushed.')] })
    const threads = withRecommendation ? [thread('positive'), neutral] : [neutral]
    const page = await show({ ...none, reddit: { ...reddit, summary: null, threads } })
    const card = page.get('[data-reddit]')
    await button(card, 'More').trigger('click')
    expect(card.text()).toContain('Where it’s mentioned')
    expect(card.text()).not.toContain('Where it’s recommended')
    const row = card.findAll('[data-reddit-thread]').at(-1)!
    expect(row.find('[data-warn]').exists()).toBe(false)
    await row.get('button').trigger('click')
    expect(row.get('[data-reddit-comment]').text()).toContain('The dialogue worked. The ending felt rushed.')
  })

  it('opens a book its readers also liked', async () => {
    const page = await show(full)
    await button(page.get('[data-reddit]'), 'More').trigger('click')
    await page.get('[data-also-liked]').trigger('click')
    expect(page.emitted('open')).toEqual([[reddit.alsoLiked[0]!.book]])
  })

  it('shows the also-liked books alone when Reddit has no comment on this one', async () => {
    const alone = { summary: null, threads: [], otherComments: [], alsoLiked: reddit.alsoLiked }
    const page = await show({ ...none, reddit: alone })
    expect(page.find('[data-reddit]').exists()).toBe(false)
    expect(page.find('[data-opinions="reviews"]').exists()).toBe(false)
    expect(page.text()).not.toContain('No reviews found')
    expect(page.get('[data-opinions="also-liked"]').text()).toContain('Its readers also liked')
    await page.get('[data-also-liked]').trigger('click')
    expect(page.emitted('open')).toEqual([[reddit.alsoLiked[0]!.book]])
  })

  it('drops a thread whose link is not on Reddit, and shows comments with no thread', async () => {
    const page = await show({
      ...none,
      reddit: { ...reddit, summary: null, alsoLiked: [], threads: [thread('x', { url: 'https://www.reddit.com.evil.example/r/a/comments/x/' })] },
    })
    const card = page.get('[data-reddit]')
    expect(card.text()).toContain('1 comment')
    await button(card, 'More').trigger('click')
    expect(card.find('[data-reddit-thread]').exists()).toBe(false)
    expect(card.text()).toContain('What they say')
    expect(card.text()).toContain('Comment old')
  })

  it('shows markup in a comment as text', async () => {
    const page = await show({ ...none, reddit: { ...reddit, threads: [], otherComments: [comment('x', '<img src=x onerror=alert(1)>')] } })
    await button(page.get('[data-reddit]'), 'More').trigger('click')
    expect(page.find('[data-reddit-comment] img').exists()).toBe(false)
    expect(page.text()).toContain('<img src=x onerror=alert(1)>')
  })
})

describe('criticLean', () => {
  it.each([
    [{ positive: 3, mixed: 1, negative: 0 }, 'positive'],
    [{ positive: 1, mixed: 0, negative: 3 }, 'negative'],
    [{ positive: 2, mixed: 0, negative: 2 }, 'mixed'],
    [{ positive: 2, mixed: 1, negative: 1 }, 'mixed'],
    [{ positive: 0, mixed: 0, negative: 0 }, null],
  ])('reads %o as %s', (tone, lean) => {
    expect(criticLean(tone)).toBe(lean)
  })
})
