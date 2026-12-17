import { describe, expect, test } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import { HistoryChanged, WritesBlocked } from '#/lifecycle/write-gate'
import {
  classifyCredentialFailure,
  keepsRequestKey,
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
