import { assert, describe, test } from 'vitest'
import { ownedResources } from '@invimport/test-kit/owned'
import { refusedStartup } from '#test/support/refused-startup.ts'

describe('web-refused-configuration', () => {
  // Nothing listens on port 1, so a server that went on to its database would fail otherwise.
  for (const [name, env] of [
    ['without a database', {}],
    ['with a database', { INTAKE_DATABASE_URL: 'postgres://intake@127.0.0.1:1/intake' }],
  ] as const) {
    for (const [refused, setting, refusal] of [
      ['the bridge route', { INTAKE_SYNTHETIC_ROUTE: 'bridge' }, 'unsupported_synthetic_route'],
      [
        'the retired host profile',
        { INTAKE_PROCESSING_PROFILE: 'native-agent/2' },
        'unsupported_processing_profile',
      ],
      [
        'the retired VM profile',
        { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/1' },
        'unsupported_processing_profile',
      ],
    ] as const) {
      test(`the web process ${name} refuses ${refused}`, { timeout: 40_000 }, async (t) => {
        const { code, output } = await refusedStartup(ownedResources(t), 'src/main.ts', {
          ...setting,
          ...env,
        })
        assert.strictEqual(code, 1, output)
        assert.include(output, refusal)
        assert.notInclude(output, 'web_ready')
      })
    }
  }
})
