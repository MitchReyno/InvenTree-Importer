import { expect, test } from 'vitest'
import type { StartFreshEligibilityDto } from '@invimport/contracts'
import { freshEligibility } from './fresh-eligibility'

const now = { current: true, failed: false }
const settings = { ...now, revision: '4' }

const allowed = (settings_revision: string | null): StartFreshEligibilityDto => ({
  allowed: true,
  settings_revision,
})

const reaping: StartFreshEligibilityDto = {
  allowed: false,
  reason: 'session_reap_pending',
  settings_revision: null,
}

test('a decision from a current read counts, with the same settings or none', () => {
  expect(freshEligibility(allowed('4'), now, settings)).toBeUndefined()
  expect(freshEligibility(allowed(null), now, { ...settings, failed: true })).toBeUndefined()
  expect(freshEligibility(reaping, now, undefined)).toMatch(/./)
})

test.each([
  ['its read is overtaken', { current: false, failed: false }, settings, 'Updating…'],
  ['its read failed', { current: false, failed: true }, settings, 'Status unavailable'],
  ['the page holds other settings', now, { ...settings, revision: '5' }, 'Updating…'],
  ['the page holds no settings yet', now, { ...settings, revision: undefined }, 'Updating…'],
  ['the settings read is overtaken', now, { ...settings, current: false }, 'Updating…'],
  ['the settings read failed', now, { ...settings, failed: true }, 'Status unavailable'],
])('a decision waits while %s', (_when, source, held, reason) => {
  expect(freshEligibility(allowed('4'), source, held)).toBe(reason)
})

test('an overtaken refusal isn’t given as the reason, since it may have cleared', () => {
  expect(freshEligibility(reaping, { current: false, failed: false }, settings)).toBe('Updating…')
})
