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

function key(state: KeyStatusDto['state'], version: string | null = VERSION): KeyStatusDto {
  return { state, version_id: version, saved_at: null, checked_at: null }
}

function unknown(reason: 'vm_unreachable' | 'checking'): CodexProviderStatusDto {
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

test('with no key in use there was nothing to check, so it reads as no key, not a failed check', () => {
  const pill = keyPill(key('unknown', null), unknown('vm_unreachable'))

  expect(pill.word).toBe('No key')
  expect(checkFailed(pill)).toBe(false)
})

test('a key in use the VM couldn’t check takes the provider’s reason, or says it wasn’t checked', () => {
  expect(keyPill(key('unknown'), unknown('vm_unreachable')).word).toBe('Can’t reach the agent VM')
  expect(keyPill(key('unknown'), unknown('checking')).word).toBe('Checking…')
  expect(keyPill(key('unknown'), signedIn).word).toBe('Key not checked')
})

test('a profile with no agent VM claims no key: it says the host’s key isn’t checked', () => {
  const pill = keyPill(undefined, signedIn)

  expect(pill.word).toBe('Host key not checked')
  expect(checkFailed(pill)).toBe(false)
})

test('Check again is offered for a check that failed, never for a known answer or one still running', () => {
  expect(checkFailed(keyPill(key('unknown'), signedIn))).toBe(true)
  expect(checkFailed(keyPill(key('unknown'), unknown('vm_unreachable')))).toBe(true)
  expect(checkFailed(keyPill(key('unknown'), unknown('checking')))).toBe(false)
  expect(checkFailed(keyPill(key('refused'), signedIn))).toBe(false)
  expect(checkFailed(keyPill(key('saved'), signedIn))).toBe(false)
})
