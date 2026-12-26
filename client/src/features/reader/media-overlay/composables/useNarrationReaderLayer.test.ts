import { expect, it } from 'vitest'
import { effectScope } from 'vue'
import { registerNarrationReader, registerNarrationReaderLayer, useNarrationReaderLayer } from './useNarrationReaderLayer'

it('keeps the newer reader layer when the previous reader unregisters', () => {
  const { readerLayer: layer } = useNarrationReaderLayer()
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

it('counts a reader as open from its setup until it is gone', () => {
  const { openReaders } = useNarrationReaderLayer()
  const first = effectScope()
  const second = effectScope()
  first.run(registerNarrationReader)
  second.run(registerNarrationReader)

  first.stop()
  expect(openReaders.value).toBe(1)
  second.stop()
  expect(openReaders.value).toBe(0)
})
