import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import { devConfig, processingConfig } from './config.ts'

describe('config', () => {
  test('research profile configuration is explicit, server-only and carries no inventory credential', () => {
    const development = devConfig({
      INTAKE_DEV_API_KEY: 'owned-fake-key',
      INTAKE_CREDENTIAL_REF: 'owned-fake',
    })
    const legacy = processingConfig(development, {})
    assert.strictEqual(legacy.profileId, 'synthetic-session/1')
    assert.deepEqual(legacy.approvedSourceUrls, [])
    assert.deepEqual(legacy.sourceProtectedOrigins, [])
    assert.strictEqual('apiKey' in legacy, false)
    assert.strictEqual('credentialRef' in legacy, false)
    const configured = processingConfig(development, {
      INTAKE_PROCESSING_PROFILE: 'restricted-research-stub/1',
      INTAKE_PROCESSING_CHANNEL_SECRET: 'owned-fixture-channel',
      INTAKE_RESEARCH_SOURCE_URLS: JSON.stringify([
        'https://EXAMPLE.COM/b',
        'https://example.com/a',
        'https://example.com/a',
      ]),
      INTAKE_READ_ORIGIN: 'http://127.0.0.1:7102',
      INTAKE_RESEARCH_PROTECTED_ORIGINS: '["http://127.0.0.1:7102/","https://inventory.invalid/"]',
    })
    assert.strictEqual(configured.profileId, 'restricted-research-stub/1')
    assert.deepEqual(configured.approvedSourceUrls, [
      'https://example.com/a',
      'https://example.com/b',
    ])
    assert.deepEqual(configured.sourceProtectedOrigins, [
      'http://127.0.0.1:7102',
      'https://inventory.invalid',
    ])
    assert.strictEqual(configured.channelSecret, 'owned-fixture-channel')
    assert.ok(Object.isFrozen(configured))
    assert.ok(Object.isFrozen(configured.approvedSourceUrls))
    assert.ok(Object.isFrozen(configured.sourceProtectedOrigins))
  })

  test('research configuration refuses unqualified profiles and malformed or excessive URL admissions', () => {
    const development = devConfig({})
    for (const profile of ['', 'codex', 'native', 'synthetic-research/1']) {
      assert.throws(
        () => processingConfig(development, { INTAKE_PROCESSING_PROFILE: profile }),
        /unsupported_processing_profile/,
      )
    }
    for (const sourceList of [
      'null',
      '{}',
      '[1]',
      '["file:///private/evidence"]',
      '["https://user:secret@example.com/"]',
      '["https://example.com/#private"]',
      JSON.stringify(Array.from({ length: 17 }, (_, index) => `https://example.com/${index}`)),
      ' '.repeat(64 * 1024 + 1),
    ]) {
      assert.throws(() =>
        processingConfig(development, { INTAKE_RESEARCH_SOURCE_URLS: sourceList }),
      )
    }
    for (const protectedList of [
      '["https://example.com/path"]',
      '["https://example.com/?query"]',
      '["https://user:secret@example.com/"]',
      JSON.stringify(Array.from({ length: 9 }, (_, index) => `https://target${index}.example.com`)),
    ]) {
      assert.throws(() =>
        processingConfig(development, { INTAKE_RESEARCH_PROTECTED_ORIGINS: protectedList }),
      )
    }
  })

  test('invalid protected-origin configuration does not retain private URL input in errors', () => {
    const canary = 'owned-fixture-private-url-canary'
    {
      let thrown: unknown = undefined
      let didThrow = false
      try {
        ;(() =>
          processingConfig(devConfig({}), {
            INTAKE_RESEARCH_PROTECTED_ORIGINS: JSON.stringify([canary]),
          }))()
      } catch (error) {
        didThrow = true
        thrown = error
      }
      assert.strictEqual(didThrow, true)
      assert.strictEqual(
        ((error: unknown) => {
          assert.ok(error instanceof Error)
          assert.strictEqual(error.message, 'invalid_research_configuration')
          assert.strictEqual(JSON.stringify(error).includes(canary), false)
          assert.strictEqual(error.stack?.includes(canary), false)
          return true
        })(thrown),
        true,
      )
    }
  })
})
