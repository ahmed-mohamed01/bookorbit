import { expect, it } from 'vitest'
import { registerNarrationReaderLayer, useNarrationReaderLayer } from './useNarrationReaderLayer'

it('keeps the newer reader layer when the previous reader unregisters', () => {
  const layer = useNarrationReaderLayer()
  const first = document.createElement('div')
  const second = document.createElement('div')
  const unregisterFirst = registerNarrationReaderLayer(first)
  expect(layer.value).toBe(first)

  const unregisterSecond = registerNarrationReaderLayer(second)
  unregisterFirst()
  expect(layer.value).toBe(second)

  unregisterSecond()
  expect(layer.value).toBeNull()
})
