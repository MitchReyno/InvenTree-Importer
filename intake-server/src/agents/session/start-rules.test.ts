import { assert, describe, test } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import { startRules } from './start-rules.ts'

describe('start-rules', () => {
  const config = (profileId: string) =>
    ({ ...FAKE_BINDING, profileId }) as unknown as ProcessingConfig

  test('a VM worker serves only the VM profile, and a host worker every other', () => {
    for (const [profileId, servesVm] of [
      ['shared-vm-agent/4', true],
      ['native-agent/3', false],
      ['synthetic-session/1', false],
    ] as const) {
      const scope = config(profileId)
      assert.deepEqual(startRules(scope), {
        scope,
        handlerVersion: 'processing/5',
        vmProfileId: 'shared-vm-agent/4',
        servesVm,
        aside: [],
      })
    }
  })

  test('the sessions set aside are passed on', () => {
    const aside = [{ attemptId: 'attempt', queuedSince: new Date(0) }]
    assert.strictEqual(startRules(config('native-agent/3'), aside).aside, aside)
  })
})
