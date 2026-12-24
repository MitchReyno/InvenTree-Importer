import { expect, test, vi } from 'vitest'
import { reloadPage } from './reload-page'

test('reloads this address', () => {
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  reloadPage()
  expect(reload).toHaveBeenCalledOnce()
})
