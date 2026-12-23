import { assert, describe, test } from 'vitest'
import { isEarlierVersion, outdatedGuestService } from './guest-services.ts'

describe('guest-services', () => {
  test('each earlier version of a service protocol names that service', () => {
    const earlier = [
      ['bench-provider-status/1', 'status'],
      ['bench-provider-status/2', 'status'],
      ['bench-model-catalog/1', 'catalog'],
      ['bench-credential-command/1', 'command'],
      ['bench-credential-command/2', 'command'],
      ['bench-credential-command/3', 'command'],
    ] as const
    for (const [ready, service] of earlier) {
      assert.strictEqual(outdatedGuestService(ready), service, ready)
    }
  })

  test('the current versions, later ones and other greetings name none', () => {
    const none = [
      'bench-provider-status/3',
      'bench-model-catalog/2',
      'bench-credential-command/4',
      'bench-provider-status/4',
      'bench-credential-command/10',
      'bench-provider-status/0',
      'bench-provider-status/01',
      'bench-provider-status/',
      'bench-provider-status/1 ',
      'bench-provider-status/1.0',
      'bench-provider-status-x/1',
      'xbench-model-catalog/1',
      'bench-lane/1',
      'bench-provider-status',
      '',
      undefined,
      null,
      1,
      ['bench-provider-status/1'],
    ]
    for (const ready of none) {
      assert.isUndefined(outdatedGuestService(ready), JSON.stringify(ready))
    }
  })

  test('an earlier version is a lower whole number of the same family', () => {
    assert.isTrue(isEarlierVersion('bench-example/9', 'bench-example/10'))
    for (const greeted of [
      'bench-example/10',
      'bench-example/11',
      'bench-example/0',
      'bench-example/09',
      'bench-example/9 ',
      'bench-example',
      'bench-other/9',
    ]) {
      assert.isFalse(isEarlierVersion(greeted, 'bench-example/10'), greeted)
    }
  })
})
