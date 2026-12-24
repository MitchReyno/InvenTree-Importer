import { assert, describe, test } from 'vitest'
import { ownedResources } from '@invimport/test-kit/owned'
import { refusedStartup } from '#test/support/refused-startup.ts'

describe('access mode at startup', () => {
  for (const [env, code] of [
    [{ INTAKE_ACCESS_MODE: 'inventree-login' }, 'sign_in_mode_unavailable'],
    [{ INTAKE_ACCESS_MODE: 'anyone' }, 'invalid_access_mode'],
  ] as const) {
    test(`the web process refuses to start with ${code}`, { timeout: 40_000 }, async (t) => {
      const startup = await refusedStartup(ownedResources(t), 'src/main.ts', env)
      assert.strictEqual(startup.code, 1, startup.output)
      assert.include(startup.output, code)
      assert.notInclude(startup.output, 'web_ready')
    })
  }
})
