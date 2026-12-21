import { IntakeRequestError } from '@invimport/contracts/client'
import { expect, test } from 'vitest'
import { loginId } from './credential-api'
import { catalogModel } from './model-catalog'
import { credentialVm, HOLD_MS, LOGIN_LIFETIME_MS, MAX_HELD_PER_KIND } from './credential-vm'

const KEY = { provider: 'claude', authentication: 'api_key' } as const

/** The code a call on the model is refused with, or none when it answers. */
function refusalOf(call: () => unknown) {
  try {
    call()
  } catch (error) {
    if (error instanceof IntakeRequestError) {
      return `${error.status} ${error.code}`
    }
    throw error
  }

  return undefined
}

function clocked() {
  let time = Date.parse('2026-12-17T01:00:00.000Z')
  const vm = credentialVm({ now: () => time })

  return {
    vm,
    pass(ms: number) {
      time += ms
    },
  }
}

test('a check is held for an hour, and a released or run-out hold is not released again', () => {
  const { vm, pass } = clocked()
  const first = vm.check(KEY, 'a', true, 14)
  const second = vm.check(KEY, 'b', true, 14)

  expect(first).toMatchObject({ checked: 'provider', model_count: 14 })
  expect(Date.parse(first.expires_at) - Date.parse(first.checked_at)).toBe(HOLD_MS)
  expect(vm.release(first.hold_id)).toEqual({ hold_id: first.hold_id, released: true })
  expect(refusalOf(() => vm.release(first.hold_id))).toBe('409 credential_hold_unavailable')
  pass(HOLD_MS)
  expect(vm.holdState(second.hold_id)).toBe('expired')
  expect(refusalOf(() => vm.release(second.hold_id))).toBe('409 credential_hold_unavailable')
  expect(refusalOf(() => vm.release('never-made'))).toBe('409 credential_hold_unavailable')
})

test('a Claude check keeps the list it read; a Codex check has none', () => {
  const { vm } = clocked()
  const models = [catalogModel('claude-opus-5-5', 'Opus 5.5')]

  expect(vm.check(KEY, 'listed', true, 1, models).models).toEqual(models)
  expect(vm.check(KEY, 'unlisted', true, 1).models).toBeNull()
  expect(
    vm.check({ provider: 'codex', authentication: 'api_key' }, 'codex', true, 1, models).models,
  ).toBeNull()
})

test('a refused check holds nothing, and a fifth live hold of one kind is refused', () => {
  const { vm } = clocked()
  expect(refusalOf(() => vm.check(KEY, 'refused', false, 14))).toBe('422 credential_refused')
  const held = Array.from({ length: MAX_HELD_PER_KIND }, (_, index) =>
    vm.check(KEY, `k${index}`, true, 14),
  )

  expect(refusalOf(() => vm.check(KEY, 'fifth', true, 14))).toBe('409 credential_hold_limit')
  // Another kind has its own four, and a release frees a place.
  expect(vm.check({ provider: 'codex', authentication: 'api_key' }, 'o', true, 9).model_count).toBe(
    9,
  )
  vm.release(held[0]!.hold_id)
  expect(refusalOf(() => vm.check(KEY, 'sixth', true, 14))).toBeUndefined()
})

test('a key answers again with its receipt, and never once its answer was lost unkept', () => {
  const { vm } = clocked()
  const first = vm.check(KEY, 'a', true, 14)
  expect(vm.check(KEY, 'a', true, 14)).toEqual(first)

  const started = vm.startLogin('s')
  expect(vm.startLogin('s')).toEqual(started)
  vm.loseAnswer('s')
  expect(refusalOf(() => vm.startLogin('s'))).toBe('409 credential_command_dispatched')
})

test('a check whose answer was lost before it was kept left no hold, and its login stays', () => {
  const { vm } = clocked()
  const lost = vm.check(KEY, 'a', true, 14)
  vm.loseAnswer('a')

  expect(vm.holdState(lost.hold_id)).toBeUndefined()
  expect(vm.facts.hold('claude', 'api_key', lost.hold_id)).toBe('invalid')
  expect(refusalOf(() => vm.release(lost.hold_id))).toBe('409 credential_hold_unavailable')
  expect(refusalOf(() => vm.check(KEY, 'a', true, 14))).toBe('409 credential_command_dispatched')
  // It takes none of the kind's four places.
  for (let index = 0; index < MAX_HELD_PER_KIND; index += 1) {
    expect(refusalOf(() => vm.check(KEY, `k${index}`, true, 14))).toBeUndefined()
  }

  const { login_id: login } = vm.startLogin('s')
  vm.loseAnswer('s')
  expect(vm.pendingLogin).toBe(login)
})

test('the worker runs one command a provider, and a command it refuses as busy can be sent again', () => {
  const { vm } = clocked()
  const kept = vm.check(KEY, 'kept', true, 14)
  const free = vm.occupy('claude')

  expect(refusalOf(() => vm.check(KEY, 'a', true, 14))).toBe('409 credential_busy')
  // A receipt is read before the worker is asked, and another provider's worker is free.
  expect(vm.check(KEY, 'kept', true, 14)).toEqual(kept)
  expect(refusalOf(() => vm.startLogin('s'))).toBeUndefined()
  free()
  // Refused before it was sent on, so the same key is a first send.
  expect(refusalOf(() => vm.check(KEY, 'a', true, 14))).toBeUndefined()

  const busy = vm.occupy('codex')
  expect(refusalOf(() => vm.pollLogin(loginId(1)))).toBe('409 credential_busy')
  busy()
  expect(vm.pollLogin(loginId(1))).toMatchObject({ state: 'pending' })
})

test('a start replaces the pending login, whose late poll and cancel leave the new one alone', () => {
  const { vm } = clocked()
  const { login_id: first } = vm.startLogin('s1')
  const { login_id: login } = vm.startLogin('s2')

  expect(login).not.toBe(first)
  expect(vm.pendingLogin).toBe(login)
  expect(vm.pollLogin(first)).toEqual({ state: 'disconnected' })
  expect(vm.cancelLogin('c1', first)).toEqual({ state: 'disconnected', login_id: first })
  expect(vm.pendingLogin).toBe(login)
  expect(vm.pollLogin(login)).toMatchObject({ state: 'pending', login_id: login })
  expect(vm.cancelLogin('c2', login)).toEqual({ state: 'disconnected', login_id: login })
  // With none pending, a cancel has what it asked and a poll says so.
  expect(vm.cancelLogin('c3', login)).toEqual({ state: 'disconnected', login_id: login })
  expect(vm.pollLogin(login)).toEqual({ state: 'disconnected' })
})

test('a completed login answers with its hold again, until that hold is released', () => {
  const { vm, pass } = clocked()
  const { login_id: login } = vm.startLogin('s1')
  vm.operator('approved')
  const status = vm.pollLogin(login)
  if (status.state !== 'held') {
    throw new Error(`expected a held sign-in, got ${status.state}`)
  }

  expect(status.hold).toMatchObject({ provider: 'codex', authentication: 'subscription' })
  expect(vm.pendingLogin).toBeUndefined()
  // Another login pending does not hide the completed one.
  const next = vm.startLogin('s2')
  expect(vm.pollLogin(login)).toEqual(status)
  vm.release(status.hold.hold_id)
  expect(refusalOf(() => vm.pollLogin(login))).toBe('409 credential_hold_unavailable')
  // Its answer is kept only as long as its code would have lasted.
  pass(LOGIN_LIFETIME_MS)
  expect(vm.pollLogin(login)).toEqual({ state: 'disconnected' })
  expect(vm.pollLogin(next.login_id)).toEqual({ state: 'disconnected' })
})

test('a declined login is denied, and a start replaces a run-out login as it does a live one', () => {
  const { vm, pass } = clocked()
  const { login_id: login } = vm.startLogin('s1')
  vm.operator('declined')
  expect(vm.pollLogin(login)).toEqual({ state: 'denied' })

  const { login_id: ranOut } = vm.startLogin('s2')
  pass(LOGIN_LIFETIME_MS)
  const { login_id: next } = vm.startLogin('s3')
  expect(next).not.toBe(ranOut)
  expect(vm.pollLogin(next)).toMatchObject({ state: 'pending' })
})

test('a save adopts the hold it names, which then is in use and no longer a hold', () => {
  const { vm, pass } = clocked()
  const hold = vm.check(KEY, 'a', true, 14)
  const other = vm.check({ provider: 'codex', authentication: 'api_key' }, 'b', true, 9)

  // No row for a method nothing was ever chosen for (`pageFacts`).
  expect(vm.facts.presence('claude', 'api_key')).toBe('unknown')
  expect(vm.inUse('claude', 'api_key')).toBeNull()
  expect(vm.facts.hold('claude', 'api_key', hold.hold_id)).toBe('held')
  // A hold of another kind is not this kind's.
  expect(vm.facts.hold('claude', 'api_key', other.hold_id)).toBe('invalid')
  vm.apply({ credentials: { claude: { api_key: { hold_id: hold.hold_id } } } })

  expect(vm.inUse('claude', 'api_key')).toBe(hold.hold_id)
  expect(vm.facts.presence('claude', 'api_key')).toBe('present')
  expect(vm.facts.hold('claude', 'api_key', hold.hold_id)).toBe('invalid')
  expect(refusalOf(() => vm.release(hold.hold_id))).toBe('409 credential_hold_unavailable')
  pass(HOLD_MS)
  expect(vm.facts.hold('codex', 'api_key', other.hold_id)).toBe('expired')
  vm.apply({ credentials: { claude: { api_key: { remove: true } } } })
  expect(vm.facts.presence('claude', 'api_key')).toBe('missing')
})

test('a save whose second hold has run out adopts neither', () => {
  const { vm, pass } = clocked()
  const key = vm.check(KEY, 'a', true, 14)
  const token = vm.check({ provider: 'claude', authentication: 'subscription' }, 'b', true, 14)
  vm.expire(token.hold_id)
  pass(1)

  expect(
    refusalOf(() =>
      vm.apply({
        credentials: {
          claude: {
            api_key: { hold_id: key.hold_id },
            subscription: { hold_id: token.hold_id },
          },
        },
      }),
    ),
  ).toBe('422 invalid_agent_settings')
  expect(vm.holdState(key.hold_id)).toBe('held')
  expect(vm.inUse('claude', 'api_key')).toBeNull()
  expect(vm.facts.presence('claude', 'api_key')).toBe('unknown')
})
