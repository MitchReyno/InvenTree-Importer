import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { catalogueCreationSwitch, devConfig } from '#/config.ts'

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
})
