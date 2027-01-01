import { assert, describe, test } from 'vitest'
import { credentialCommand } from './credential-command.ts'

describe('shared-vm-credential-command-key-shapes', () => {
  const owner_id = '11111111-1111-4111-8111-111111111111'
  const body = 'A1b2_C3d4-E5f6G7h8'

  function check(provider: 'claude' | 'codex', key: string) {
    return { provider, kind: 'key', action: 'check', key, owner_id } as const
  }

  test('the guest takes a legacy or a personal Claude Console key to check', () => {
    for (const key of [`sk-ant-api03-${body}`, `sk-ant-usr-${body}`]) {
      assert.deepEqual(credentialCommand('claude', check('claude', key)), check('claude', key))
    }
  })

  test('the guest refuses a token, an Admin API key or an OpenAI key as a Claude key', () => {
    for (const key of [
      `sk-ant-oat01-${body}`,
      `sk-ant-admin01-${body}`,
      `sk-ant-ort01-${body}`,
      `sk-ant-sid01-${body}`,
      'sk-ant-usr-short',
      `sk-proj-${body}`,
    ]) {
      assert.throws(
        () => credentialCommand('claude', check('claude', key)),
        /invalid_credential_command/,
        key,
      )
    }
  })

  test('a Codex key is still any sk- key that is not Anthropic’s', () => {
    const key = `sk-proj-${body}`
    assert.deepEqual(credentialCommand('codex', check('codex', key)), check('codex', key))
    assert.throws(
      () => credentialCommand('codex', check('codex', `sk-ant-usr-${body}`)),
      /invalid_credential_command/,
    )
  })
})
