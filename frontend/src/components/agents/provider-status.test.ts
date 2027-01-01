import { expect, test } from 'vitest'
import type { CodexProviderStatusDto, KeyStatusDto } from '@invimport/contracts'
import { checkFailed, keyPill } from './provider-status'

const VERSION = '81000000000040008000000000000001'

const signedIn: CodexProviderStatusDto = {
  state: 'signed_in',
  checked_at: '2026-11-24T05:00:00.000Z',
  refreshing: false,
  last_sign_in_failure: null,
}

const AT = '2026-11-24T05:00:00.000Z'

/**
 * A key's status as the server projects it. The guest's answer for a version carries both its
 * times (`intake-server/src/agents/shared-vm/credentials/api-key.ts`, `status`); with no answer,
 * or no version, the server gives neither
 * (`intake-server/src/agents/credentials/credential-status.service.ts`, `project`).
 */
function key(state: KeyStatusDto['state'], version: string | null = VERSION): KeyStatusDto {
  const answered = version !== null && state !== 'unknown'
  return {
    state,
    version_id: version,
    saved_at: answered ? AT : null,
    checked_at: answered ? AT : null,
  }
}

function unknown(
  reason:
    'vm_unreachable' | 'checking' | 'timeout' | 'busy' | 'service_unavailable' | 'not_configured',
): CodexProviderStatusDto {
  return { state: 'unknown', reason, last_sign_in_failure: null }
}

test('a key the VM answered for reads as saved, missing or rejected, whatever the sign-in says', () => {
  expect(keyPill(key('saved'), signedIn).word).toBe('Key saved')
  expect(keyPill(key('not_saved', null), signedIn).word).toBe('No key')
  expect(keyPill(key('refused'), unknown('vm_unreachable'))).toEqual({
    word: 'Key rejected',
    tone: 'bad',
    glyph: '×',
  })
})

test('with no key chosen it says so, and offers no check: only a known absence reads as no key', () => {
  const pill = keyPill(key('unknown', null), signedIn)

  expect(pill.word).toBe('No key chosen')
  expect(checkFailed(pill)).toBe(false)
  expect(keyPill(key('unknown', null), unknown('checking')).word).toBe('No key chosen')
})

test.each(['timeout', 'busy', 'service_unavailable', 'checking'] as const)(
  'a subscription sign-in’s own trouble (%s) is never shown as the key’s',
  (reason) => {
    expect(keyPill(key('unknown', null), unknown(reason)).word).toBe('No key chosen')
    expect(keyPill(key('unknown'), unknown(reason)).word).toBe('Key not checked')
  },
)

test('with no key chosen and the VM out of reach, it gives the reason, never an absence', () => {
  const pill = keyPill(key('unknown', null), unknown('vm_unreachable'))

  expect(pill.word).toBe('Can’t reach the agent VM')
  expect(checkFailed(pill)).toBe(true)
})

test('a key in use the VM couldn’t check takes the provider’s reason, or says it wasn’t checked', () => {
  expect(keyPill(key('unknown'), unknown('vm_unreachable')).word).toBe('Can’t reach the agent VM')
  expect(keyPill(key('unknown'), unknown('checking')).word).toBe('Key not checked')
  expect(keyPill(key('unknown'), signedIn).word).toBe('Key not checked')
})

test('a profile with no agent VM claims no key: it says the host’s key isn’t checked', () => {
  // A host profile's worker answers `not_configured` for the subscription
  // (`intake-server/src/agents/session/session-worker-main.ts`).
  const pill = keyPill(undefined, unknown('not_configured'))

  expect(pill.word).toBe('Host key not checked')
  expect(checkFailed(pill)).toBe(false)
})

test('Check again is offered for a key that wasn’t checked, never for a known answer', () => {
  expect(checkFailed(keyPill(key('unknown'), signedIn))).toBe(true)
  expect(checkFailed(keyPill(key('unknown'), unknown('vm_unreachable')))).toBe(true)
  expect(checkFailed(keyPill(key('unknown'), unknown('checking')))).toBe(true)
  expect(checkFailed(keyPill(key('refused'), signedIn))).toBe(false)
  expect(checkFailed(keyPill(key('saved'), signedIn))).toBe(false)
})
