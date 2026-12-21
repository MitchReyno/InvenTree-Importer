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
      models: null,
    },
  }
}

const REMOVE: CredentialDraft = { kind: 'remove' }

function view(inputs: Partial<CredentialInputs>) {
  return credentialView({
    draft: null,
    applied: undefined,
    sent: null,
    sending: false,
    status: undefined,
    failed: false,
    ...inputs,
  })
}

describe('whether one is in place', () => {
  test.each([
    { status: true, inPlace: 'yes' },
    { status: false, inPlace: 'no' },
    // No status new enough for the settings the page knows of: older, failed or not read yet.
    { status: undefined, inPlace: 'unknown' },
  ] as const)('status $status: $inPlace', ({ status, inPlace }) => {
    expect(view({ status }).inPlace).toBe(inPlace)
  })

  test('what a save carried never stands in for a status', () => {
    expect(view({ applied: held('a') }).inPlace).toBe('unknown')
    expect(view({ applied: REMOVE }).inPlace).toBe('unknown')
    expect(view({ applied: held('a'), status: false }).inPlace).toBe('no')
  })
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
    expect(view({ draft: held('a'), applied: held('a') })).toMatchObject({
      pending: 'none',
      hold: null,
      drafted: 'a',
    })
    expect(view({ draft: REMOVE, applied: REMOVE }).pending).toBe('none')
  })

  test('a change made since that save is pending, over what the status says is in place', () => {
    expect(view({ draft: held('b'), applied: held('a'), status: true })).toMatchObject({
      pending: 'replace',
      drafted: 'b',
    })
    expect(view({ draft: REMOVE, applied: held('a'), status: true }).pending).toBe('remove')
    expect(view({ draft: held('b'), applied: REMOVE, status: false }).pending).toBe('add')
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

  test('offers nothing while what is in place is unknown, with or without a change drafted', () => {
    for (const draft of [null, held('a'), REMOVE]) {
      for (const subject of [chatGPT, claudeKey]) {
        expect(credentialButton(view({ draft }), subject)).toEqual({
          does: 'wait',
          reason: 'The sign-in status isn’t known yet.',
        })
        expect(credentialButton(view({ draft, failed: true }), subject)).toEqual({
          does: 'wait',
          reason: 'The sign-in status couldn’t be read. Check again.',
        })
      }
    }
  })

  test('on a host profile says where the credential lives, known or not', () => {
    expect(credentialButton(view({}), { ...claudeKey, host: true })).toEqual({ does: 'host' })
    expect(credentialButton(view({ failed: true }), { ...claudeKey, host: true })).toEqual({
      does: 'host',
    })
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

test('with what is in place unknown, a dialog offers no removal, even of a drafted one', () => {
  expect(removable(view({ draft: held('a') }))).toBe(false)
  expect(removable(view({ draft: held('a'), failed: true }))).toBe(false)
  expect(removable(view({ draft: held('a'), status: false }))).toBe(true)
})

describe('a change a save of unknown outcome carries', () => {
  test('can’t be taken back, on the card or in its dialog', () => {
    const carried = view({ draft: held('a'), sent: held('a'), status: false })
    expect(carried.pending).toBe('add')
    expect(carried.undoable).toBe(false)
    expect(removable(carried)).toBe(false)
    const signOut = view({ draft: REMOVE, sent: REMOVE, status: true })
    expect(signOut.undoable).toBe(false)
  })

  test('a change made after the save was sent can', () => {
    expect(view({ draft: held('b'), sent: held('a') }).undoable).toBe(true)
  })

  test('a change carried by a save that got no answer is unconfirmed, not unsaved', () => {
    expect(view({ draft: held('a'), sent: held('a') }).unconfirmed).toBe(true)
    expect(view({ draft: REMOVE, sent: REMOVE, status: true }).unconfirmed).toBe(true)
    // While the request is out it is still simply unsaved, and so is a change drafted since.
    expect(view({ draft: held('a'), sent: held('a'), sending: true }).unconfirmed).toBe(false)
    expect(view({ draft: held('b'), sent: held('a') }).unconfirmed).toBe(false)
    expect(view({ draft: held('a'), sent: null }).unconfirmed).toBe(false)
    // Once the save is known to have applied, nothing is pending.
    expect(view({ draft: held('a'), applied: held('a') }).unconfirmed).toBe(false)
    expect(view({ draft: REMOVE, sent: null, status: true }).undoable).toBe(true)
    expect(view({ draft: held('a'), sent: null }).undoable).toBe(true)
  })

  test('nothing pending has nothing to take back', () => {
    expect(view({ draft: null, sent: held('a') }).undoable).toBe(false)
  })
})
