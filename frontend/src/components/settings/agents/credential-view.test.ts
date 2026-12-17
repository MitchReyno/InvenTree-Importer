import { describe, expect, test } from 'vitest'
import {
  credentialButton,
  credentialView,
  keepsCredential,
  removable,
  type CredentialInputs,
} from './credential-view'
import type { CredentialDraft } from './page-draft'

function held(id: string): CredentialDraft {
  return {
    kind: 'hold',
    hold: {
      hold_id: id,
      checked_at: '2026-12-17T01:00:00.000Z',
      expires_at: '2026-12-17T02:00:00.000Z',
      model_count: 3,
    },
  }
}

const REMOVE: CredentialDraft = { kind: 'remove' }

function view(inputs: Partial<CredentialInputs>) {
  return credentialView({
    draft: null,
    applied: undefined,
    sent: null,
    confirmed: undefined,
    status: undefined,
    reading: false,
    ...inputs,
    unread: inputs.unread ?? inputs.reading ?? false,
  })
}

describe('whether one is in place', () => {
  test.each([
    { status: true, reading: false, applied: undefined, inPlace: 'yes' },
    { status: false, reading: false, applied: undefined, inPlace: 'no' },
    { status: undefined, reading: false, applied: undefined, inPlace: 'unknown' },
    // A save's read is out: the status is from before it.
    { status: true, reading: true, applied: undefined, inPlace: 'unknown' },
    { status: false, reading: true, applied: undefined, inPlace: 'unknown' },
    // Only what the save is known to have done says more.
    { status: false, reading: true, applied: held('a'), inPlace: 'yes' },
    { status: true, reading: true, applied: REMOVE, inPlace: 'no' },
    { status: true, reading: true, applied: null, inPlace: 'unknown' },
    // Once a newer read has landed, it is the answer.
    { status: false, reading: false, applied: held('a'), inPlace: 'no' },
    { status: true, reading: false, applied: REMOVE, inPlace: 'yes' },
  ] as const)(
    'status $status, reading $reading, applied $applied.kind: $inPlace',
    ({ status, reading, applied, inPlace }) => {
      expect(view({ status, reading, applied }).inPlace).toBe(inPlace)
    },
  )
})

describe('what saving would do', () => {
  test.each([
    { draft: null, status: true, pending: 'none' },
    { draft: held('a'), status: true, pending: 'replace' },
    { draft: held('a'), status: false, pending: 'add' },
    { draft: held('a'), status: undefined, pending: 'add' },
    { draft: REMOVE, status: true, pending: 'remove' },
  ] as const)('draft $draft.kind over status $status: $pending', ({ draft, status, pending }) => {
    expect(view({ draft, status }).pending).toBe(pending)
  })

  test('a change a save known to have applied carried is no longer pending', () => {
    expect(view({ draft: held('a'), applied: held('a'), reading: true })).toMatchObject({
      pending: 'none',
      hold: null,
      drafted: 'a',
      inPlace: 'yes',
    })
    expect(view({ draft: REMOVE, applied: REMOVE, reading: true }).pending).toBe('none')
  })

  test('a change made since that save is pending, over what it left in place', () => {
    expect(view({ draft: held('b'), applied: held('a'), reading: true })).toMatchObject({
      pending: 'replace',
      drafted: 'b',
    })
    expect(view({ draft: REMOVE, applied: held('a'), reading: true }).pending).toBe('remove')
    expect(view({ draft: held('b'), applied: REMOVE, reading: true }).pending).toBe('add')
    expect(view({ draft: held('b'), applied: null, status: true }).pending).toBe('replace')
  })

  test('a save whose outcome is unknown leaves the draft’s change pending', () => {
    expect(view({ draft: held('a'), applied: undefined, status: false }).pending).toBe('add')
  })

  test('a pending add or replace names the credential it holds', () => {
    expect(view({ draft: held('a'), status: true }).hold?.hold_id).toBe('a')
    expect(view({ draft: REMOVE, status: true }).hold).toBeNull()
  })
})

describe('the card’s button', () => {
  const claudeKey = { provider: 'claude', method: 'api_key', host: false } as const
  const chatGPT = { provider: 'codex', method: 'subscription', host: false } as const

  test('waits until the status says what kind of profile this is', () => {
    expect(credentialButton(view({ status: true }), { ...claudeKey, host: undefined })).toEqual({
      does: 'wait',
      reason: 'Waiting for the sign-in status.',
    })
  })

  test('waits while a save’s status read is out, whatever the old status said', () => {
    for (const status of [true, false, undefined]) {
      expect(credentialButton(view({ status, reading: true }), chatGPT)).toEqual({
        does: 'wait',
        reason: 'Reading the sign-in status after the save.',
      })
    }
  })

  test('on a host profile says where the credential lives', () => {
    expect(credentialButton(view({}), { ...claudeKey, host: true })).toEqual({ does: 'host' })
  })

  test('signs ChatGPT out only when a sign-in is in place and no change is drafted', () => {
    expect(credentialButton(view({ status: true }), chatGPT)).toEqual({ does: 'sign_out' })
    expect(credentialButton(view({ status: false }), chatGPT)).toEqual({
      does: 'open',
      keeps: false,
    })
    expect(credentialButton(view({ status: true, draft: REMOVE }), chatGPT)).toEqual({
      does: 'open',
      keeps: false,
    })
    expect(credentialButton(view({ status: true, draft: held('a') }), chatGPT)).toEqual({
      does: 'open',
      keeps: true,
    })
    expect(credentialButton(view({ status: true }), claudeKey)).toEqual({
      does: 'open',
      keeps: true,
    })
  })
})

test.each([
  { name: 'in place, nothing drafted', inputs: { status: true }, keeps: true, removes: true },
  { name: 'none in place', inputs: { status: false }, keeps: false, removes: false },
  { name: 'unknown', inputs: {}, keeps: false, removes: false },
  {
    name: 'a first one drafted',
    inputs: { status: false, draft: held('a') },
    keeps: true,
    removes: true,
  },
  {
    name: 'a replacement drafted',
    inputs: { status: true, draft: held('a') },
    keeps: true,
    removes: true,
  },
  {
    name: 'a removal drafted',
    inputs: { status: true, draft: REMOVE },
    keeps: false,
    removes: false,
  },
])(
  '$name: saving keeps one $keeps, a dialog offers removal $removes',
  ({ inputs, keeps, removes }) => {
    expect(keepsCredential(view(inputs))).toBe(keeps)
    expect(removable(view(inputs))).toBe(removes)
  },
)

describe('a status read that failed after a save', () => {
  test.each([
    { confirmed: 'hold', inPlace: 'yes' },
    { confirmed: 'remove', inPlace: 'no' },
    { confirmed: undefined, inPlace: 'unknown' },
  ] as const)(
    'what the save did still stands: $confirmed is $inPlace',
    ({ confirmed, inPlace }) => {
      // The failed read left no status, or an old one: neither is used.
      for (const status of [undefined, true, false]) {
        expect(view({ confirmed, status, unread: true }).inPlace).toBe(inPlace)
      }
    },
  )

  test('a sign-in the save put in place is offered for sign-out, not for a second sign-in', () => {
    const saved = view({ confirmed: 'hold', unread: true })
    expect(
      credentialButton(saved, { provider: 'codex', method: 'subscription', host: false }),
    ).toEqual({ does: 'sign_out' })
  })

  test('a status read that answers is used again', () => {
    expect(view({ confirmed: 'hold', status: false }).inPlace).toBe('no')
  })
})

describe('a change a save of unknown outcome carries', () => {
  test('can’t be taken back, on the card or in its dialog', () => {
    const carried = view({ draft: held('a'), sent: held('a') })
    expect(carried.pending).toBe('add')
    expect(carried.undoable).toBe(false)
    expect(removable(carried)).toBe(false)
    const signOut = view({ draft: REMOVE, sent: REMOVE, status: true })
    expect(signOut.undoable).toBe(false)
  })

  test('a change made after the save was sent can', () => {
    expect(view({ draft: held('b'), sent: held('a') }).undoable).toBe(true)
    expect(view({ draft: REMOVE, sent: null, status: true }).undoable).toBe(true)
    expect(view({ draft: held('a'), sent: null }).undoable).toBe(true)
  })

  test('nothing pending has nothing to take back', () => {
    expect(view({ draft: null, sent: held('a') }).undoable).toBe(false)
  })
})
