import { assert, describe, test } from 'vitest'
import { ownedResources } from '@invimport/test-kit/owned'
import { refusedStartup } from '#test/support/refused-startup.ts'

describe('web-synthetic-route', () => {
  // Nothing listens on port 1, so a server that went on to its database would fail otherwise.
  for (const [name, env] of [
    ['without a database', {}],
    ['with a database', { INTAKE_DATABASE_URL: 'postgres://intake@127.0.0.1:1/intake' }],
  ] as const) {
    test(`the web process ${name} refuses the bridge route`, { timeout: 40_000 }, async (t) => {
      const { code, output } = await refusedStartup(ownedResources(t), 'src/main.ts', {
        INTAKE_SYNTHETIC_ROUTE: 'bridge',
        ...env,
      })
      assert.strictEqual(code, 1, output)
      assert.include(output, 'unsupported_synthetic_route')
      assert.notInclude(output, 'web_ready')
    })
  }
})
