import { assert, test, describe } from 'vitest'
import { devConfig, processingConfig } from '#/config.ts'

describe('config', () => {
  test('the fake development profile is the owned test target; others are configured targets', () => {
    assert.strictEqual(devConfig({ INTAKE_TARGET_PROFILE: 'fake' }).targetKind, 'owned_test')
    assert.strictEqual(devConfig({ INTAKE_TARGET_PROFILE: 'read-only' }).targetKind, 'configured')
    assert.strictEqual(devConfig({}).targetKind, 'configured')
  })

  test('only the session profiles are accepted, and an unset profile is the scripted session one', () => {
    const config = devConfig({ INTAKE_TARGET_PROFILE: 'fake' })
    assert.strictEqual(processingConfig(config, {}).profileId, 'synthetic-session/1')
    for (const profile of ['synthetic-session/1', 'native-agent/3', 'shared-vm-agent/4']) {
      const selected = processingConfig(config, { INTAKE_PROCESSING_PROFILE: profile })
      assert.strictEqual(selected.profileId, profile)
    }
    for (const profile of [
      'synthetic-research/1',
      'synthetic-research/2',
      'restricted-research-stub/1',
      'native-agent/1',
      'native-agent/2',
      'shared-vm-agent/1',
      'shared-vm-agent/2',
      'shared-vm-agent/3',
      '',
    ]) {
      assert.throws(
        () => processingConfig(config, { INTAKE_PROCESSING_PROFILE: profile }),
        /^unsupported_processing_profile$/,
        profile,
      )
    }
  })

  test('the scripted session runs only on the local route', () => {
    const config = devConfig({ INTAKE_TARGET_PROFILE: 'fake' })
    assert.strictEqual(
      processingConfig(config, { INTAKE_SYNTHETIC_ROUTE: 'local' }).profileId,
      'synthetic-session/1',
    )
    for (const route of ['bridge', 'unknown', '']) {
      assert.throws(
        () => processingConfig(config, { INTAKE_SYNTHETIC_ROUTE: route }),
        /^unsupported_synthetic_route$/,
        route,
      )
    }
  })
})
