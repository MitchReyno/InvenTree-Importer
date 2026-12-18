import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { holdId } from '#/test/credential-api'
import { credentialVm } from '#/test/credential-vm'
import { fakeCredentialCommands, fakeProviderStatus, fakeVm } from './fake-runner'

const KEY = holdId(1)
const SIGN_IN = holdId(2)
const opened = { ...fakeVm }

beforeEach(() => {
  vi.useFakeTimers()
  fakeVm.vm = credentialVm({
    inUse: { claude: { api_key: KEY }, codex: { subscription: SIGN_IN } },
  })
  fakeVm.codexCheckEndsAt = 0
})
afterEach(() => {
  Object.assign(fakeVm, opened)
  vi.useRealTimers()
})

/** A fake command answers after the fake VM's delay. */
async function answered<T>(command: Promise<T>) {
  const settled = command.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  )
  await vi.runAllTimersAsync()
  return settled
}

test('a check of the key in use is accepted, and the status shows that key', async () => {
  const check = { authentication: 'api_key', version_id: KEY } as const

  expect(await answered(fakeCredentialCommands.checkProvider('claude', check))).toEqual({
    value: { provider: 'claude', ...check, result: 'accepted' },
  })
  expect(fakeProviderStatus('7').credentials.claude.api_key).toMatchObject({
    state: 'saved',
    version_id: KEY,
  })
})

test('a check of a version no longer in use is refused as changed', async () => {
  const check = { authentication: 'api_key', version_id: holdId(3) } as const

  expect(await answered(fakeCredentialCommands.checkProvider('claude', check))).toMatchObject({
    error: { status: 409, code: 'credential_changed' },
  })
})

test('a check of a ChatGPT sign-in answers checking and starts the account check', async () => {
  const check = { authentication: 'subscription', version_id: SIGN_IN } as const

  expect(fakeProviderStatus('7').codex).toMatchObject({ state: 'signed_in', refreshing: false })
  const sent = fakeCredentialCommands.checkProvider('codex', check)
  await vi.advanceTimersByTimeAsync(500)
  expect(await sent).toEqual({ provider: 'codex', ...check, result: 'checking' })
  expect(fakeProviderStatus('7').codex).toMatchObject({ refreshing: true })

  await vi.advanceTimersByTimeAsync(1500)
  expect(fakeProviderStatus('7').codex).toMatchObject({ refreshing: false })
})
