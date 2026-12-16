import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { executedTuples, runs } from '@invimport/test-kit'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'
import type { CredentialHoldDto } from '@invimport/contracts'
import {
  apiError,
  apiJson,
  credentialClient,
  held,
  holdId,
  HOLDS,
  RELEASE,
  sentCalls,
} from '#/test/credential-api'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { CredentialCheckDialog } from './CredentialCheckDialog'

/*
 * Four rules, checked over random sequences of typing, checking, answers (accepted, refused,
 * lost before or after the agent VM held the key), using and closing:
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

type Pending = { key: string; text: string; answer: ReturnType<typeof deferred<Response>> }

/** What the server did with one check key (`checkCredential` in credential-holds.service.ts). */
type Outcome = { text: string; hold?: number; reached: boolean }

async function run(seed: number, steps: number) {
  const random = generator(seed)

  const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)] as T

  const log: string[] = []
  const broken: string[] = []
  const pending: Pending[] = []
  const byKey = new Map<string, Outcome>()
  const textOf = new Map<string, string>()
  const released = new Set<string>()
  let holds = 0
  let used: { hold: CredentialHoldDto; field: string } | undefined

  const send = vi.fn<typeof fetch>(async (...request) => {
    const [call] = sentCalls({ mock: { calls: [request] } })
    const body = call?.body ?? {}
    if (call?.path === RELEASE) {
      const id = String(body.hold_id)
      // Only a live hold is released (`releaseLiveHold` in
      // intake-server/src/agents/credentials/credential-holds.repository.ts).
      if (!textOf.has(id) || released.has(id)) {
        broken.push(`released hold ${id}, which the server doesn’t hold`)

        return apiError('credential_hold_unavailable', 409)
      }
      released.add(id)

      return apiJson({ hold_id: body.hold_id, released: true })
    }
    if (call?.path !== HOLDS) {
      throw new Error(`unexpected_request ${call?.path}`)
    }
    const key = String(body.idempotency_key)
    const text = String(body.key)
    const before = byKey.get(key)
    if (before && before.text !== text) {
      broken.push('one check key carried two texts')
    }
    const answer = deferred<Response>()
    pending.push({ key, text, answer })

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

  /** The server answers the oldest check still out. */
  function answer(how = pick(['held', 'held', 'refused', 'lost-before', 'lost-after'] as const)) {
    const next = pending.shift()
    if (!next) {
      return
    }
    log.push(`answer ${how}`)
    const before = byKey.get(next.key)
    if (before?.hold !== undefined) {
      // A resend of a check that held the key finds that hold.
      before.reached = true
      next.answer.resolve(held(before.hold))

      return
    }
    if (how === 'refused') {
      next.answer.resolve(apiError('credential_refused', 422))
    } else if (how === 'lost-before') {
      next.answer.reject(new TypeError('network_failed'))
    } else {
      holds += 1
      textOf.set(holdId(holds), next.text)
      byKey.set(next.key, { text: next.text, hold: holds, reached: how === 'held' })
      if (how === 'held') {
        next.answer.resolve(held(holds))
      } else {
        next.answer.reject(new TypeError('network_failed'))
      }
    }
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
  let reached = 0
  try {
    for (let step = 0; step < steps && input(); step += 1) {
      reached = step + 1
      pick([type, type, submit, submit, submit, answer, answer, close])()
      await settle()
      check()
    }
    close()
    while (pending.length > 0) {
      answer('held')
      await settle()
    }
    await settle()
    check()
    const where = `seed ${seed}: ${log.join(' → ')}`
    for (const outcome of byKey.values()) {
      const id = outcome.hold === undefined ? undefined : holdId(outcome.hold)
      if (id !== undefined && outcome.reached && id !== used?.hold.hold_id) {
        expect(released.has(id), `left hold ${outcome.hold} held; ${where}`).toBe(true)
      }
    }
  } catch (caught) {
    throw new Error(`seed ${seed}: ${log.join(' → ')}`, { cause: caught })
  } finally {
    cleanup()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  return reached
}

test('random sequences of typing, checks, answers, Use and closing keep the dialog’s rules', async () => {
  const seeds = runs('frontend/credential-check')
  const executed = executedTuples('frontend/credential-check', 'default')
  try {
    for (let seed = 1; seed <= seeds; seed += 1) {
      executed.add(seed, await run(seed, 16))
    }
  } finally {
    executed.report()
  }
}, 120_000)
