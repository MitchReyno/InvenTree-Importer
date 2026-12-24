import { describe, expect, test, vi } from 'vitest'
import { bootstrapReply, signInBootstrapReply } from '@invimport/contracts/testing'
import {
  anotherWorkspace,
  createPageAccess,
  mayUseWorkspace,
  NEW_PAGE,
  nextAccess,
  signInMode,
  type AccessEvent,
  type PageAccess,
} from './page-access'

const answered = (answer: ReturnType<typeof signInBootstrapReply>): AccessEvent => ({
  type: 'answered',
  answer,
})

const allowed = answered(signInBootstrapReply())

const refused = (status: 'sign_in_required' | 'access_unverified' | 'setup_required') =>
  answered(signInBootstrapReply({ status }))

const denied = answered(signInBootstrapReply({ status: 'access_denied' }))
const elsewhere = answered(
  signInBootstrapReply({ target_id: '70000000-0000-4000-8000-0000000000cc' }),
)

const after = (...events: AccessEvent[]) => events.reduce(nextAccess, NEW_PAGE)

const working = after(allowed)
const paused = after(allowed, refused('sign_in_required'))
const covered = after(allowed, denied)

describe('design.md: what an open page does', () => {
  type View = PageAccess['view']
  const table: [string, AccessEvent, [View, View, View]][] = [
    ['allowed, same workspace', allowed, ['working', 'working', 'working']],
    ['allowed, another workspace', elsewhere, ['paused', 'paused', 'covered']],
    ['sign_in_required', refused('sign_in_required'), ['paused', 'paused', 'covered']],
    ['access_unverified', refused('access_unverified'), ['paused', 'paused', 'covered']],
    ['setup_required', refused('setup_required'), ['paused', 'paused', 'covered']],
    ['access_denied', denied, ['covered', 'covered', 'covered']],
    [
      'signed out elsewhere, with unsaved edits',
      { type: 'signed_out_elsewhere', unsaved: true },
      ['covered', 'covered', 'covered'],
    ],
    [
      'signed out elsewhere, with none',
      { type: 'signed_out_elsewhere', unsaved: false },
      ['new', 'new', 'new'],
    ],
    ['signed out here', { type: 'cleared', signedOut: 'here' }, ['new', 'new', 'new']],
    ['edits discarded', { type: 'cleared', signedOut: 'elsewhere' }, ['new', 'new', 'new']],
  ]

  test.each(table)('%s', (_name, event, views) => {
    expect([working, paused, covered].map((page) => nextAccess(page, event).view)).toEqual(views)
  })

  test('a cleared page holds no workspace, and says where the sign-out was', () => {
    const page = nextAccess(covered, { type: 'cleared', signedOut: 'here' })
    expect(page).toEqual({ ...NEW_PAGE, signedOut: 'here' })
    expect(nextAccess(page, refused('sign_in_required')).signedOut).toBe('here')
    expect(nextAccess(page, allowed)).toMatchObject({ view: 'working', signedOut: null })
  })

  test('discarding stays on offer through later refusals after a sign-out elsewhere', () => {
    const page = nextAccess(working, { type: 'signed_out_elsewhere', unsaved: true })
    expect(nextAccess(page, refused('access_unverified')).signedOut).toBe('elsewhere')
  })
})

test('a tab that holds no workspace stays new through every refusal', () => {
  for (const event of [refused('sign_in_required'), refused('setup_required'), denied]) {
    expect(after(event).view).toBe('new')
  }
})

test('another workspace keeps the one held, until access to that one returns', () => {
  const page = nextAccess(working, elsewhere)
  expect(anotherWorkspace(page)).toBe(true)
  expect(page.shown).toEqual(working.shown)
  expect(mayUseWorkspace(page)).toBe(false)
  expect(nextAccess(page, allowed)).toMatchObject({ view: 'working' })
})

test('a development key is always in use, remounts on another identity and returns to setup', () => {
  const page = after({ type: 'answered', answer: bootstrapReply() })
  expect(signInMode(page)).toBe(false)
  expect(mayUseWorkspace(NEW_PAGE)).toBe(true)

  const moved = bootstrapReply({ target_id: '70000000-0000-4000-8000-0000000000cc' })
  expect(nextAccess(page, { type: 'answered', answer: moved })).toMatchObject({
    view: 'working',
    shown: moved,
  })
  const setup = bootstrapReply({ status: 'setup_required', csrf_token: null })
  expect(nextAccess(page, { type: 'answered', answer: setup }).view).toBe('new')
})

test('a server that starts asking for sign-in pauses a development-key page rather than drop its work', () => {
  const page = after({ type: 'answered', answer: bootstrapReply() }, refused('sign_in_required'))
  expect(page.view).toBe('paused')
  expect(nextAccess(page, { type: 'answered', answer: bootstrapReply() }).view).toBe('working')
})

test('the store tells its owner of a change before its listeners', () => {
  const order: string[] = []
  const store = createPageAccess((page, before) => order.push(`${before.view}>${page.view}`))
  const listener = vi.fn(() => order.push('heard'))
  const stop = store.subscribe(listener)
  store.apply(allowed)
  stop()
  store.apply(denied)
  expect(order).toEqual(['new>working', 'heard', 'working>covered'])
})

test('starting again drops the workspace and keeps the latest answer', () => {
  const store = createPageAccess(() => undefined)
  store.apply(allowed)
  store.apply(refused('sign_in_required'))
  store.restart()
  expect(store.current()).toMatchObject({ view: 'new', shown: undefined })
  expect(store.current().answer?.status).toBe('sign_in_required')

  store.apply({ type: 'cleared', signedOut: 'here' })
  store.restart()
  expect(store.current()).toEqual({ ...NEW_PAGE, signedOut: 'here' })
})
