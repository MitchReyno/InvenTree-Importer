import { assert, describe, test } from 'vitest'
import { ownedResources } from '@invimport/test-kit/owned'
import { refusedStartup } from '#test/support/refused-startup.ts'

describe('access mode at startup', () => {
  test('the web process refuses to start with an unknown mode', { timeout: 40_000 }, async (t) => {
    const startup = await refusedStartup(ownedResources(t), 'src/main.ts', {
      INTAKE_ACCESS_MODE: 'anyone',
    })
    assert.strictEqual(startup.code, 1, startup.output)
    assert.include(startup.output, 'invalid_access_mode')
    assert.notInclude(startup.output, 'web_ready')
  })
})
