import { assert, test, describe } from 'vitest'
import { catalogueCreationSwitch, devConfig, processingConfig } from '#/config.ts'
import { configuredInputVersion } from '#/processing/stage-policy.service.ts'

describe('config', () => {
  test('the fake development profile is the owned test target; others are configured targets', () => {
    assert.strictEqual(devConfig({ INTAKE_TARGET_PROFILE: 'fake' }).targetKind, 'owned_test')
    assert.strictEqual(devConfig({ INTAKE_TARGET_PROFILE: 'read-only' }).targetKind, 'configured')
    assert.strictEqual(devConfig({}).targetKind, 'configured')
  })

  test('only the owned test fake takes the catalogue creation switch', () => {
    const fake = { INTAKE_TARGET_PROFILE: 'fake' }
    assert.strictEqual(catalogueCreationSwitch(fake, devConfig(fake)), false)
    const on = { ...fake, INTAKE_TEST_CATALOGUE_CREATION: 'owned_test' }
    assert.strictEqual(catalogueCreationSwitch(on, devConfig(on)), true)
    for (const env of [
      { INTAKE_TEST_CATALOGUE_CREATION: 'owned_test' },
      { INTAKE_TARGET_PROFILE: 'read-only', INTAKE_TEST_CATALOGUE_CREATION: 'owned_test' },
      { ...fake, INTAKE_TEST_CATALOGUE_CREATION: 'on' },
    ]) {
      assert.throws(
        () => catalogueCreationSwitch(env, devConfig(env)),
        /unsupported_catalogue_creation_switch/,
      )
    }
  })

  test('only the profiles that seal stage inputs are accepted, and an unset profile is the scripted session one', () => {
    const config = devConfig({ INTAKE_TARGET_PROFILE: 'fake' })
    assert.strictEqual(processingConfig(config, {}).profileId, 'synthetic-session/1')
    for (const profile of ['synthetic-session/1', 'native-agent/3', 'shared-vm-agent/4']) {
      const selected = processingConfig(config, { INTAKE_PROCESSING_PROFILE: profile })
      assert.strictEqual(selected.profileId, profile)
      assert.strictEqual(configuredInputVersion(selected), 'bench-intake-input/7')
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
})
