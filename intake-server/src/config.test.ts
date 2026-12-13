import { test } from 'node:test'
import assert from 'node:assert/strict'
import { catalogueCreationSwitch, devConfig } from '#/config.ts'
import { describe } from 'node:test'

describe('config', () => {
  test('the fake development profile is the owned test target; others are configured targets', () => {
    assert.equal(devConfig({ INTAKE_TARGET_PROFILE: 'fake' }).targetKind, 'owned_test')
    assert.equal(devConfig({ INTAKE_TARGET_PROFILE: 'read-only' }).targetKind, 'configured')
    assert.equal(devConfig({}).targetKind, 'configured')
  })

  test('only the owned test fake takes the catalogue creation switch', () => {
    const fake = { INTAKE_TARGET_PROFILE: 'fake' }
    assert.equal(catalogueCreationSwitch(fake, devConfig(fake)), false)
    const on = { ...fake, INTAKE_TEST_CATALOGUE_CREATION: 'owned_test' }
    assert.equal(catalogueCreationSwitch(on, devConfig(on)), true)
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
