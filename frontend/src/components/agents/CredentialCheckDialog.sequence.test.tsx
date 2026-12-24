import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { executedTuples, runs } from '@invimport/test-kit'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'
import type { CredentialHoldDto } from '@invimport/contracts'
import { apiError, credentialClient, HOLDS, RELEASE, sentCalls } from '#/test/credential-api'
import { credentialVm, holdRouteReply } from '#/test/credential-vm'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { CredentialCheckDialog } from './CredentialCheckDialog'

/*
 * Four rules, checked over random sequences of typing, checking, answers (accepted, refused,
 * lost before or after the agent VM held the key), using and closing. The server is the shared
 * model in `#/test/credential-vm`, which cites the intake-server code each answer follows.
 *
 * 1. The hold the dialog hands over was made for the text in the field when Use was pressed.
 * 2. Once the dialog has closed and every answer has landed, each hold whose answer reached the
 *    dialog is the one handed over or has been released, and the one handed over is not released.
 * 3. One check key never carries two different texts.
 * 4. It releases only a hold the server has, and never the same one twice.
 *
 * A hold whose answer was lost is the server's to expire unless the same text is checked again,
 * which the same check key then finds.
 */

const TEXTS = [`sk-ant-api03-${'a'.repeat(24)}`, `sk-ant-api03-${'b'.repeat(24)}`, 'not-a-key']

function generator(seed: number) {
  let state = seed >>> 0

  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)

    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

type Pending = {
  body: Record<string, unknown>
  text: string
  answer: ReturnType<typeof deferred<Response>>
}

async function run(seed: number, steps: number) {
  const random = generator(seed)

  const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)] as T

  const log: string[] = []
  const broken: string[] = []
  const pending: Pending[] = []
  const vm = credentialVm()
  const textOfKey = new Map<string, string>()
  // The text each hold was made for, and the holds whose answer reached the dialog.
  const textOf = new Map<string, string>()
  const reached = new Set<string>()
  const released = new Set<string>()
  // The key of each text's check whose outcome the dialog was never told: while the dialog is
  // open that text is the same check, so a hold it made is found, not doubled.
  const owed = new Map<string, string>()
  let used: { hold: CredentialHoldDto; field: string } | undefined

  const send = vi.fn<typeof fetch>(async (...request) => {
    const [call] = sentCalls({ mock: { calls: [request] } })
    const body = call?.body ?? {}
    if (call?.path === RELEASE) {
      const id = String(body.hold_id)
      if (vm.holdState(id) !== 'held') {
        broken.push(`released hold ${id}, which the server doesn’t hold`)
      }
      released.add(id)

      return holdRouteReply(vm, { path: RELEASE, body })
    }
    if (call?.path !== HOLDS) {
      throw new Error(`unexpected_request ${call?.path}`)
    }
    const key = String(body.idempotency_key)
    const text = String(body.key)
    if ((textOfKey.get(key) ?? text) !== text) {
      broken.push('one check key carried two texts')
    }
    textOfKey.set(key, text)
    if (pending.some((other) => other.text === text)) {
      broken.push('the same text checked twice at once')
    }
    if (owed.has(text) && owed.get(text) !== key) {
      broken.push('text whose check got no answer sent as a new check')
    }
    const answer = deferred<Response>()
    pending.push({ body, text, answer })

    return answer.promise
  })

  function Harness() {
    const [open, setOpen] = useState(true)
    if (!open) {
      return <p>Closed</p>
    }

    return (
      <CredentialCheckDialog
        client={credentialClient((...request) => send(...request))}
        kind={{ provider: 'claude', method: 'api_key' }}
        saved
        removable={false}
        inDraft={null}
        onUse={(hold) => {
          used = { hold, field: field() }
          setOpen(false)
        }}
        onRemove={() => {}}
        onClose={() => setOpen(false)}
      />
    )
  }

  const input = () => screen.queryByLabelText<HTMLInputElement>('API key')

  const field = () => input()?.value.trim() ?? ''

  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

  const ANSWERS = [
    'held',
    'held',
    'refused',
    'lost-before',
    'lost-after',
    'lost-unkept',
    'busy',
    'unavailable',
  ] as const

  /**
   * The server answers the oldest check still out, or its answer is lost: before it reached the
   * server, after the server kept it, or (`lost-unkept`) after the guest held the key and before
   * the API kept a receipt, so the same check can never answer. `busy` is the worker running
   * another command for Claude, and `unavailable` the API failing to read the check's receipt
   * (`credentialReceipt` in intake-server/src/agents/credentials/credential-receipt.service.ts):
   * neither reaches the guest.
   */
  async function answer(how = pick(ANSWERS)) {
    const next = pending.shift()
    if (!next) {
      return
    }
    log.push(`answer ${how}`)
    const key = String(next.body.idempotency_key)
    if (how === 'lost-before') {
      owed.set(next.text, key)
      next.answer.reject(new TypeError('network_failed'))

      return
    }
    if (how === 'unavailable') {
      next.answer.resolve(apiError('credential_unavailable', 503))

      return
    }
    const replay = vm.answered(String(next.body.idempotency_key))
    const free = how === 'busy' ? vm.occupy('claude') : undefined
    const response = holdRouteReply(
      vm,
      { path: HOLDS, body: next.body },
      { accepted: how !== 'refused', modelCount: 14 },
    )
    const body = response.ok ? ((await response.clone().json()) as CredentialHoldDto) : undefined
    if (body && !textOf.has(body.hold_id)) {
      textOf.set(body.hold_id, next.text)
    }
    free?.()
    // A resend the server answers from its receipt keeps that receipt.
    if (how === 'lost-unkept' && !replay) {
      vm.loseAnswer(String(next.body.idempotency_key))
    }
    if (how === 'lost-after' || how === 'lost-unkept') {
      owed.set(next.text, key)
      next.answer.reject(new TypeError('network_failed'))

      return
    }
    // A busy worker says nothing of an earlier attempt; any other answer settles the check.
    if (how !== 'busy') {
      owed.delete(next.text)
    }
    if (body) {
      reached.add(body.hold_id)
    }
    next.answer.resolve(response)
  }

  function type() {
    const text = pick(TEXTS)
    const target = input()
    if (target) {
      log.push(`type ${TEXTS.indexOf(text)}`)
      fireEvent.change(target, { target: { value: text } })
    }
  }

  function submit() {
    const button = screen.queryByRole('button', { name: /^(Check key|Check again|Use this key)$/ })
    if (button) {
      log.push(`press ${button.textContent}`)
      fireEvent.click(button)
    }
  }

  function close() {
    const cancel = screen.queryByRole('button', { name: 'Cancel' })
    if (cancel) {
      log.push('close')
      fireEvent.click(cancel)
    }
  }

  function check() {
    const where = `seed ${seed}: ${log.join(' → ')}`
    expect(broken, where).toEqual([])
    if (used) {
      const id = used.hold.hold_id
      expect(textOf.get(id), `handed over a hold made for other text; ${where}`).toBe(used.field)
      expect(released.has(id), `released the hold it handed over; ${where}`).toBe(false)
    }
  }

  render(<Harness />)
  let stepsRun = 0
  try {
    for (let step = 0; step < steps && input(); step += 1) {
      stepsRun = step + 1
      await pick([type, type, submit, submit, submit, answer, answer, close])()
      await settle()
      check()
    }
    close()
    while (pending.length > 0) {
      await answer('held')
      await settle()
    }
    await settle()
    check()
    const where = `seed ${seed}: ${log.join(' → ')}`
    for (const id of reached) {
      if (id !== used?.hold.hold_id) {
        expect(released.has(id), `left hold ${id} held; ${where}`).toBe(true)
      }
    }
  } catch (caught) {
    throw new Error(`seed ${seed}: ${log.join(' → ')}`, { cause: caught })
  } finally {
    cleanup()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  return stepsRun
}

/** The most one sequence may average on a slow runner. */
const RUN_MS = 300

test(
  'random sequences of typing, checks, answers, Use and closing keep the dialog’s rules',
  async () => {
    const seeds = runs('frontend/credential-check')
    const executed = executedTuples('frontend/credential-check', 'default')
    try {
      for (let seed = 1; seed <= seeds; seed += 1) {
        executed.add(seed, await run(seed, 16))
      }
    } finally {
      executed.report()
    }
  },
  runs('frontend/credential-check') * RUN_MS + 60_000,
)
