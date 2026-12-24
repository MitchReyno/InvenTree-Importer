import { describe, expect, test } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import { HistoryChanged, WritesBlocked, type WriteBlock } from '#/lifecycle/write-gate'
import {
  classifyCredentialFailure,
  keepsRequestKey,
  notSentReason,
  refusalReason,
  requestProblem,
  type CredentialFailure,
} from './credential-failure'

function refusal(code: string, status: number) {
  return new IntakeRequestError(status, code)
}

describe('classifyCredentialFailure', () => {
  test.each<[string, unknown, CredentialFailure]>([
    ['no answer', new TypeError('network_failed'), { kind: 'unknown' }],
    [
      'a refusal that holds nothing',
      refusal('credential_refused', 422),
      {
        kind: 'refused',
        code: 'credential_refused',
      },
    ],
    [
      'an outcome the API calls unknown',
      refusal('credential_outcome_unknown', 503),
      {
        kind: 'unknown',
      },
    ],
    [
      'a key passed to the agent VM once already',
      refusal('credential_command_dispatched', 409),
      {
        kind: 'spent',
      },
    ],
    [
      'a write the gate refused',
      new WritesBlocked('no_database'),
      {
        kind: 'not_sent',
        block: 'no_database',
      },
    ],
  ])('%s', (_, error, expected) => {
    expect(classifyCredentialFailure(error)).toEqual(expected)
  })

  test('a history change says whether the request had been sent', () => {
    expect(classifyCredentialFailure(new HistoryChanged(200))).toEqual({
      kind: 'boundary',
    })
    expect(classifyCredentialFailure(new HistoryChanged())).toEqual({
      kind: 'not_sent',
      block: 'history_changed',
    })
  })
})

describe('keepsRequestKey', () => {
  const unknown: CredentialFailure = { kind: 'unknown' }
  const notSent: CredentialFailure = { kind: 'not_sent', block: 'no_database' }
  const beforeReceipt: CredentialFailure = { kind: 'refused', code: 'credential_unavailable' }
  const afterReceipt: CredentialFailure = { kind: 'refused', code: 'credential_refused' }

  test('a first attempt is sent again only when it got no usable answer', () => {
    expect(keepsRequestKey(unknown, false)).toBe(true)
    expect(keepsRequestKey(notSent, false)).toBe(false)
    expect(keepsRequestKey(beforeReceipt, false)).toBe(false)
    expect(keepsRequestKey(afterReceipt, false)).toBe(false)
  })

  test('a resend stays the same request until an answer says what the first attempt did', () => {
    expect(keepsRequestKey(unknown, true)).toBe(true)
    expect(keepsRequestKey(notSent, true)).toBe(true)
    expect(keepsRequestKey(beforeReceipt, true)).toBe(true)
    expect(keepsRequestKey({ kind: 'refused', code: 'credential_busy' }, true)).toBe(true)
    expect(keepsRequestKey(afterReceipt, true)).toBe(false)
    expect(keepsRequestKey({ kind: 'spent' }, true)).toBe(false)
    expect(keepsRequestKey({ kind: 'boundary' }, true)).toBe(false)
  })
})

describe('a request the sign-in gate refused', () => {
  test.each([
    [401, 'sign_in_required', 'Your session has ended.'],
    [403, 'access_unverified', 'InvenTree can’t confirm your access.'],
    [403, 'access_denied', 'Intake refused the request.'],
    [503, 'setup_required', 'This server isn’t fully set up.'],
  ])('%i %s holds nothing, keeps a resend’s key and says why', (status, code, reason) => {
    const failure = classifyCredentialFailure(refusal(code, status))
    expect(failure).toEqual({ kind: 'refused', code })
    expect(keepsRequestKey(failure, false)).toBe(false)
    expect(keepsRequestKey(failure, true)).toBe(true)
    expect(refusalReason(code)).toContain(reason)
  })
})

describe('requestProblem', () => {
  test.each<[string, unknown, string]>([
    [
      'a refusal the worker names',
      refusal('credential_vm_unreachable', 503),
      'Couldn’t check. Couldn’t reach the agent VM. Check that it is running and paired, then try again.',
    ],
    [
      'a write the gate refused',
      new WritesBlocked('no_database'),
      'Couldn’t check. Intake is running without its database, so sign-ins can’t be changed. Nothing was sent.',
    ],
    ['no answer', new TypeError('network_failed'), 'Couldn’t check. Try again.'],
    // Neither says anything of the agent VM, so it is not blamed.
    [
      'a version no longer in use',
      refusal('credential_changed', 409),
      'Couldn’t check. Try again.',
    ],
    ['a request the API refused', refusal('invalid_request', 400), 'Couldn’t check. Try again.'],
  ])('%s', (_, error, expected) => {
    expect(requestProblem('Couldn’t check', error, 'sign-ins')).toBe(expected)
  })
})

test.each<[WriteBlock, RegExp]>([
  ['no_access', /confirm your access/],
  ['no_database', /without its database/],
  ['update_required', /needs an update/],
  ['history_changed', /was restored/],
])('a change stopped by %s says why', (block, reason) => {
  expect(notSentReason(block, 'sign-ins')).toMatch(reason)
})
