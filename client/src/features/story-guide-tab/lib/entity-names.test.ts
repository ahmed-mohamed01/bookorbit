import { describe, expect, it } from 'vitest'
import { canFoldNames, foldNames } from './entity-names'

describe('foldNames', () => {
  it('folds a long list and keeps a list that would hide only one', () => {
    expect(foldNames([1, 2, 3, 4, 5, 6], false)).toEqual({ shown: [1, 2, 3, 4], hidden: 2 })
    expect(foldNames([1, 2, 3, 4, 5], false)).toEqual({ shown: [1, 2, 3, 4, 5], hidden: 0 })
    expect(foldNames([1, 2, 3, 4, 5, 6], true)).toEqual({ shown: [1, 2, 3, 4, 5, 6], hidden: 0 })
    expect([canFoldNames(5), canFoldNames(6)]).toEqual([false, true])
  })
})
