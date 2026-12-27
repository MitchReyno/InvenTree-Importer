import { expect, test } from 'vitest'
import { MAX_RETURN_PATH_LENGTH } from '@invimport/contracts'
import { failureInAddress, returnPath } from './sign-in-address'

test('names a failure only when the server sent one', () => {
  expect(failureInAddress('?sign_in=unavailable')).toBe('unavailable')
  expect(failureInAddress('?sign_in=anything')).toBeNull()
  expect(failureInAddress('')).toBeNull()
})

test('returns to this page without an earlier outcome', () => {
  expect(returnPath({ pathname: '/', search: '?sign_in=failed', hash: '#batch/lots' })).toBe(
    '/#batch/lots',
  )
  expect(returnPath({ pathname: '/', search: '?a=1&sign_in=failed', hash: '' })).toBe('/?a=1')
})

test('an address too long for a sign-in returns to the start', () => {
  const hash = `#${'x'.repeat(MAX_RETURN_PATH_LENGTH)}`
  expect(returnPath({ pathname: '/', search: '', hash })).toBe('/')
})
