import { assert, describe, test } from 'vitest'
import { requireCodexThreadPolicy } from './codex-thread-policy.ts'

describe('codex-thread-policy', () => {
  test('a thread is admitted only with the sandbox and provider its session asked for', () => {
    const selection = { provider: 'codex', authentication: 'subscription', model: 'm' } as const
    const keyed = { ...selection, authentication: 'api_key' } as const
    const host = {
      approvalPolicy: 'never',
      sandbox: { type: 'readOnly' },
      modelProvider: 'openai',
    }
    const guest = { ...host, sandbox: { type: 'dangerFullAccess' } }
    requireCodexThreadPolicy(host, selection)
    requireCodexThreadPolicy(guest, selection, true)
    requireCodexThreadPolicy({ ...guest, modelProvider: 'bench_openai' }, keyed, true)

    const refused = /agent_policy_refused/
    assert.throws(() => requireCodexThreadPolicy(guest, selection), refused)
    assert.throws(() => requireCodexThreadPolicy(host, selection, true), refused)
    assert.throws(() => requireCodexThreadPolicy(host, keyed), refused)
    const asking = { ...host, approvalPolicy: 'on-request' }
    assert.throws(() => requireCodexThreadPolicy(asking, selection), refused)
    const unnamed = { ...host, sandbox: undefined }
    assert.throws(() => requireCodexThreadPolicy(unnamed, selection), /agent_protocol_invalid/)
  })
})
