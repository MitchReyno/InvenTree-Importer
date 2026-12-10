import { afterEach, vi } from 'vitest'

// The config's restore options act before the next test; this also undoes the last test's stubs
// and spies, so none outlives its test into the file's teardown or a later file.
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})
