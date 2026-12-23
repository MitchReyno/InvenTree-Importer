import { assert, describe, test } from 'vitest'
import { CredentialHolder } from './credential.ts'

const saved = { token: 'saved-token', savedAt: '2026-01-01T00:00:00.000Z' }

describe('credential', () => {
  test('the environment token is used until one is saved, and again after a revert', () => {
    const holder = new CredentialHolder('environment-token', null)
    assert.strictEqual(holder.current(), 'environment-token')
    assert.deepEqual(holder.state(), {
      credential_source: 'environment',
      credential_saved_at: null,
    })

    holder.replace(saved)
    assert.strictEqual(holder.current(), 'saved-token')
    holder.revert()
    assert.strictEqual(holder.current(), 'environment-token')
    assert.strictEqual(holder.state().credential_source, 'environment')
  })

  test('the state gives the source and save time and never a token', () => {
    const holder = new CredentialHolder('environment-token', saved)

    assert.deepEqual(holder.state(), {
      credential_source: 'saved',
      credential_saved_at: saved.savedAt,
    })
    assert.notInclude(JSON.stringify([holder, holder.state()]), 'token"')
    assert.notInclude(JSON.stringify(holder), 'environment-token')
  })
})
