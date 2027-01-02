import { expect, test, vi } from 'vitest'
import { executedTuples, runs } from '@invimport/test-kit'
import { HISTORY_HEADER, UPDATE_REQUIRED_HEADER } from '@invimport/contracts'
import { processingClient } from '@invimport/contracts/client'
import { classifyFailure } from '#/operator/command-failure'
import {
  createWriteGate,
  ForeignTarget,
  HistoryChanged,
  readsOnly,
  requiresUpdate,
  UnqualifiedHistory,
  sendToIntake,
  WritesBlocked,
  type WriteBlock,
  type WriteGate,
} from './write-gate'

const url = (path: string) => new URL(path, location.origin)

test('reads, and the Records lookup POST, stay allowed once writes are blocked', () => {
  expect(readsOnly('GET', url('/api/v1/batches/b/records'))).toBe(true)
  expect(readsOnly('head', url('/api/v1/readiness'))).toBe(true)
  expect(readsOnly('POST', url('/api/v1/batches/b/records/existing/lookup'))).toBe(true)
  expect(readsOnly('POST', url('/api/v1/batches/b/records/existing/lookup/x'))).toBe(false)
  expect(readsOnly('POST', url('/api/v1/connection-status/check'))).toBe(false)
  expect(readsOnly('PUT', url('/api/v1/agent-settings'))).toBe(false)
  expect(readsOnly('DELETE', url('/api/v1/batches/b'))).toBe(false)
})

test('after update-required the Records lookup POST is refused too; without a database it is not', async () => {
  const lookup = url('/api/v1/batches/b/records/existing/lookup')
  expect(readsOnly('POST', lookup, 'no_database')).toBe(true)
  expect(readsOnly('POST', lookup, 'update_required')).toBe(false)
  expect(readsOnly('GET', url('/api/v1/batches/b/records'), 'update_required')).toBe(true)

  const transport = vi.fn(async () => new Response('{}'))
  const gate = createWriteGate(transport)
  gate.latch('update_required')
  await expect(gate.fetch(lookup, { method: 'POST' })).rejects.toBeInstanceOf(WritesBlocked)
  expect(transport).not.toHaveBeenCalled()
})

test('a latched gate refuses mutating requests at dispatch, for the rest of the page', async () => {
  const transport = vi.fn(async () => new Response('{}'))
  const gate = createWriteGate(transport)
  const listener = vi.fn()
  gate.subscribe(listener)

  await gate.fetch('/api/v1/agents/pause', { method: 'PUT' })
  expect(transport).toHaveBeenCalledOnce()

  gate.latch('update_required')
  gate.latch('update_required')
  expect(listener).toHaveBeenCalledOnce()
  expect(gate.blocked()).toBe('update_required')
  await expect(gate.fetch('/api/v1/agents/pause', { method: 'PUT' })).rejects.toBeInstanceOf(
    WritesBlocked,
  )
  await expect(
    gate.fetch(new Request(url('/api/v1/agents/credentials/holds/codex'), { method: 'POST' })),
  ).rejects.toBeInstanceOf(WritesBlocked)
  expect(transport).toHaveBeenCalledOnce()

  await gate.fetch('/api/v1/header-work')
  expect(transport).toHaveBeenCalledTimes(2)
})

test('a later update-required replaces a no-database latch, and the lookup POST then stops', async () => {
  const lookup = url('/api/v1/batches/b/records/existing/lookup')
  const transport = vi.fn(async () => new Response('{}'))
  const gate = createWriteGate(transport)
  const listener = vi.fn()
  gate.subscribe(listener)

  gate.latch('no_database')
  await gate.fetch(lookup, { method: 'POST' })
  expect(transport).toHaveBeenCalledOnce()

  gate.latch('update_required')
  gate.latch('no_database')
  expect(gate.blocked()).toBe('update_required')
  expect(listener).toHaveBeenCalledTimes(2)
  await expect(gate.fetch(lookup, { method: 'POST' })).rejects.toBeInstanceOf(WritesBlocked)
  expect(transport).toHaveBeenCalledOnce()
})

test('a server refusing this build latches update-required and reports the write as not sent', async () => {
  const refusal = new Response(
    JSON.stringify({
      code: 'update_required',
      message: 'This page is out of date. Reload it before saving changes.',
      recovery: 'refresh',
      correlation_id: 'r1',
    }),
    { status: 409, headers: { [UPDATE_REQUIRED_HEADER]: '1' } },
  )
  const transport = vi.fn(async () => refusal)
  const gate = createWriteGate(transport)
  const listener = vi.fn()
  gate.subscribe(listener)

  const send = gate.fetch('/api/v1/batches/b/capture', { method: 'PATCH' })
  await expect(send).rejects.toEqual(new WritesBlocked('update_required'))
  expect(gate.blocked()).toBe('update_required')
  expect(listener).toHaveBeenCalledOnce()

  await expect(gate.fetch('/api/v1/agents/pause', { method: 'PUT' })).rejects.toBeInstanceOf(
    WritesBlocked,
  )
  expect(transport).toHaveBeenCalledOnce()
})

test('an ordinary refusal leaves the gate open', async () => {
  const transport = vi.fn(async () => new Response('{}', { status: 409 }))
  const gate = createWriteGate(transport)

  const response = await gate.fetch('/api/v1/batches/b/capture', { method: 'PATCH' })
  expect(response.status).toBe(409)
  expect(gate.blocked()).toBeNull()
})

const HISTORY_A = '70000000-0000-4000-8000-00000000000a'
const HISTORY_B = '70000000-0000-4000-8000-00000000000b'

const named = (history: string, init: ResponseInit = {}) =>
  new Response('{}', {
    ...init,
    headers: { ...(init.headers as Record<string, string>), [HISTORY_HEADER]: history },
  })

const sentHistory = (call: unknown[]) =>
  new Headers((call[1] as RequestInit | undefined)?.headers).get(HISTORY_HEADER)

test('every Intake API request names the history the page holds', async () => {
  const transport = vi.fn<typeof fetch>(async () => named(HISTORY_A))
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)

  await gate.fetch('/api/v1/agents/pause', { method: 'PUT', headers: { 'x-other': '1' } })
  await gate.fetch('/api/v1/header-work')
  expect(sentHistory(transport.mock.calls[0])).toBe(HISTORY_A)
  expect(new Headers(transport.mock.calls[0][1]?.headers).get('x-other')).toBe('1')
  expect(sentHistory(transport.mock.calls[1])).toBe(HISTORY_A)

  const request = new Request(new URL('/api/v1/agents/pause', location.origin), { method: 'PUT' })
  await gate.fetch(request)
  expect((transport.mock.calls[2][0] as Request).headers.get(HISTORY_HEADER)).toBe(HISTORY_A)
})

test('a response from another history is a boundary: nothing sent before it, or until adoption, is used', async () => {
  let release: (response: Response) => void = () => undefined

  const held = new Promise<Response>((resolve) => {
    release = resolve
  })
  const transport = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(held)
    .mockResolvedValueOnce(named(HISTORY_B))
    .mockResolvedValue(named(HISTORY_B))
  const gate = createWriteGate(transport)
  const listener = vi.fn()
  gate.subscribe(listener)
  gate.observeHistory(HISTORY_A)
  listener.mockClear()

  // A save is out when an ordinary read comes back from the restored database.
  const save = gate.fetch('/api/v1/batches/b', { method: 'PATCH' })
  const read = gate.fetch('/api/v1/header-work')
  await expect(read).rejects.toBeInstanceOf(HistoryChanged)
  expect(gate.boundary()).toBe(true)
  expect(gate.blocked()).toBe('history_changed')
  expect(listener).toHaveBeenCalledOnce()

  // Its acknowledgement arrives later, as a success, and is still kept out.
  release(named(HISTORY_A, { status: 200 }))
  const late = await save.catch((error: unknown) => error)
  expect(late).toBeInstanceOf(HistoryChanged)
  expect((late as HistoryChanged).status).toBe(200)
  // Outcome in the restored history is unknown without validating a receipt against B.
  expect(classifyFailure(late)).toEqual({ kind: 'boundary', code: 'history_changed' })

  // Until the page adopts the restored history, it sends nothing, reads included.
  await expect(gate.fetch('/api/v1/header-work')).rejects.toBeInstanceOf(HistoryChanged)
  expect(transport).toHaveBeenCalledTimes(2)

  gate.adoptHistory(HISTORY_B)
  expect(gate.epoch()).toBe(1)
  expect(gate.blocked()).toBeNull()
  await gate.fetch('/api/v1/batches/b', { method: 'PATCH' })
  expect(sentHistory(transport.mock.calls[2])).toBe(HISTORY_B)
})

test('a refusal naming another history is a boundary, not update-required', async () => {
  const transport = vi.fn<typeof fetch>(async () =>
    named(HISTORY_B, { status: 409, headers: { [UPDATE_REQUIRED_HEADER]: '1' } }),
  )
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)

  await expect(gate.fetch('/api/v1/batches/b', { method: 'PATCH' })).rejects.toBeInstanceOf(
    HistoryChanged,
  )
  expect(gate.blocked()).toBe('history_changed')
})

test('a head moving backwards is a boundary under the same history, and adopting it remounts', async () => {
  const transport = vi.fn<typeof fetch>(async () => named(HISTORY_A))
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)
  gate.markBoundary()
  await expect(gate.fetch('/api/v1/header-work')).rejects.toBeInstanceOf(HistoryChanged)
  gate.adoptHistory(HISTORY_A)
  expect(gate.epoch()).toBe(1)
  await gate.fetch('/api/v1/header-work')
  expect(transport).toHaveBeenCalledOnce()
})

test('a no-database response names no history and starts no boundary', async () => {
  const gate = createWriteGate(vi.fn<typeof fetch>(async () => named('none')))
  await gate.fetch('/api/v1/header-work')
  expect(gate.history()).toBeUndefined()
  expect(gate.boundary()).toBe(false)
})

test('a response from the earlier history arriving after adoption starts no second boundary', async () => {
  let release: (response: Response) => void = () => undefined

  const transport = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        release = resolve
      }),
    )
    .mockResolvedValue(named(HISTORY_B))
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)
  const held = gate.fetch('/api/v1/header-work')
  gate.observeHistory(HISTORY_B)
  gate.adoptHistory(HISTORY_B)

  release(named(HISTORY_A))
  await expect(held).rejects.toBeInstanceOf(HistoryChanged)
  expect(gate.boundary()).toBe(false)
  expect(gate.blocked()).toBeNull()
})

test('a body still arriving when the boundary comes never reaches its caller', async () => {
  let finish: () => void = () => undefined

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"saved":'))
      finish = () => {
        controller.enqueue(new TextEncoder().encode('true}'))
        controller.close()
      }
    },
  })
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(body, { headers: { [HISTORY_HEADER]: HISTORY_A } }))
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)
  const save = gate.fetch('/api/v1/batches/b', { method: 'PATCH' })
  await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce())
  gate.markBoundary()
  finish()
  await expect(save).rejects.toBeInstanceOf(HistoryChanged)
})

test('a fetch bound to one mount refuses to send once the page adopts another history', async () => {
  let served = HISTORY_A
  const transport = vi.fn<typeof fetch>(async () => named(served))
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)
  const earlier = gate.bound()
  await earlier('/api/v1/header-work')

  served = HISTORY_B
  gate.markBoundary()
  gate.adoptHistory(HISTORY_B)
  await expect(earlier('/api/v1/batches/b', { method: 'PATCH' })).rejects.toBeInstanceOf(
    HistoryChanged,
  )
  expect(transport).toHaveBeenCalledOnce()
  await gate.bound()('/api/v1/header-work')
  expect(transport).toHaveBeenCalledTimes(2)
})

const HISTORY_C = '70000000-0000-4000-8000-00000000000c'

test('observing a second replacement during a pending boundary bumps generation and notifies listeners', () => {
  const gate = createWriteGate()
  const listener = vi.fn()
  gate.observeHistory(HISTORY_A)
  gate.subscribe(listener)

  gate.observeHistory(HISTORY_B)
  const genB = gate.generation()
  expect(gate.boundary()).toBe(true)
  expect(listener).toHaveBeenCalledOnce()

  // Observing the same candidate B again keeps the prepared generation intact.
  gate.observeHistory(HISTORY_B)
  expect(gate.generation()).toBe(genB)
  expect(listener).toHaveBeenCalledOnce()

  // Observing a newer replacement C invalidates B's generation and notifies listeners.
  gate.observeHistory(HISTORY_C)
  expect(gate.generation()).toBe(genB + 1)
  expect(listener).toHaveBeenCalledTimes(2)
})

test('a no-database latch does not mask a pending boundary, while update-required does', () => {
  const gate = createWriteGate()
  gate.observeHistory(HISTORY_A)
  gate.observeHistory(HISTORY_B)
  expect(gate.blocked()).toBe('history_changed')

  gate.latch('no_database')
  expect(gate.blocked()).toBe('history_changed')

  gate.latch('update_required')
  expect(gate.blocked()).toBe('update_required')
})

test('seeded random sequence keeps boundary, latch priority and epoch-bound invariants', async () => {
  const seed = 20261207
  let state = seed >>> 0

  const nextInt = (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    // TODO(#728): the low bits repeat every few calls, so `nextInt(4)` follows the call's position.
    return state % max
  }

  const histories = [HISTORY_A, HISTORY_B, HISTORY_C] as const
  const transport = vi.fn<typeof fetch>(async () => named(HISTORY_A))
  const gate = createWriteGate(transport)
  const log: string[] = []
  let expectedUpdateRequired = false
  let expectedNoDatabase = false
  let expectedBoundary = false
  let expectedObserved: 'unobserved' | 'none' | string = 'unobserved'
  let pendingCandidate: { kind: 'history'; id: string } | { kind: 'none' } | undefined
  let expectedEpoch = 0
  let staleBound = gate.bound(0)

  const steps = runs('frontend/write-gate')
  let reached = 0
  try {
    for (let step = 0; step < steps; step += 1) {
      reached = step + 1
      const action = nextInt(7)
      if (action === 0) {
        const id = histories[nextInt(histories.length)]!
        log.push(`observe:${id.slice(-1)}`)
        const prevGen = gate.generation()
        gate.observeHistory(id)
        if (!expectedBoundary) {
          if (expectedObserved === 'unobserved') {
            expectedObserved = id
          } else if (id !== expectedObserved) {
            expectedBoundary = true
            pendingCandidate = { kind: 'history', id }
            expect(gate.generation()).toBe(prevGen + 1)
          }
        } else if (pendingCandidate === undefined) {
          if (id !== expectedObserved) {
            pendingCandidate = { kind: 'history', id }
            expect(gate.generation()).toBe(prevGen + 1)
          } else {
            pendingCandidate = { kind: 'history', id }
            expect(gate.generation()).toBe(prevGen)
          }
        } else if (pendingCandidate.kind !== 'history' || pendingCandidate.id !== id) {
          pendingCandidate = { kind: 'history', id }
          expect(gate.generation()).toBe(prevGen + 1)
        } else {
          expect(gate.generation()).toBe(prevGen)
        }
      } else if (action === 1) {
        log.push('observe:none')
        const prevGen = gate.generation()
        gate.observeNoDatabase()
        if (!expectedBoundary) {
          if (expectedObserved === 'unobserved') {
            expectedObserved = 'none'
            if (!expectedUpdateRequired) {
              expectedNoDatabase = true
            }
            expect(gate.generation()).toBe(prevGen)
          } else if (expectedObserved !== 'none') {
            expectedBoundary = true
            pendingCandidate = { kind: 'none' }
            expect(gate.generation()).toBe(prevGen + 1)
          } else {
            if (!expectedUpdateRequired) {
              expectedNoDatabase = true
            }
            expect(gate.generation()).toBe(prevGen)
          }
        } else if (pendingCandidate?.kind !== 'none') {
          pendingCandidate = { kind: 'none' }
          expect(gate.generation()).toBe(prevGen + 1)
        } else {
          expect(gate.generation()).toBe(prevGen)
        }
      } else if (action === 2) {
        log.push('markBoundary')
        const prevGen = gate.generation()
        gate.markBoundary()
        expectedBoundary = true
        pendingCandidate = undefined
        expect(gate.generation()).toBe(prevGen + 1)
      } else if (action === 3) {
        const id = nextInt(4) === 3 ? undefined : histories[nextInt(histories.length)]!
        log.push(`adopt:${id ? id.slice(-1) : 'none'}`)
        gate.adoptHistory(id)
        expectedObserved = id ?? 'none'
        expectedBoundary = false
        pendingCandidate = undefined
        expectedEpoch += 1
        staleBound = gate.bound(expectedEpoch - 1)
      } else if (action === 4) {
        log.push('latch:no_database')
        gate.latch('no_database')
        if (!expectedUpdateRequired) {
          expectedNoDatabase = true
        }
      } else if (action === 5) {
        log.push('latch:update_required')
        gate.latch('update_required')
        expectedUpdateRequired = true
      } else {
        log.push('fetch')
        const callsBefore = transport.mock.calls.length
        if (expectedEpoch > 0) {
          await expect(staleBound('/api/v1/header-work')).rejects.toBeInstanceOf(HistoryChanged)
          expect(transport).toHaveBeenCalledTimes(callsBefore)
        }
        if (expectedBoundary) {
          await expect(gate.fetch('/api/v1/header-work')).rejects.toBeInstanceOf(HistoryChanged)
          if (!expectedUpdateRequired && !expectedNoDatabase) {
            await expect(
              gate.fetch('/api/v1/agents/credentials/holds', { method: 'POST' }),
            ).rejects.toBeInstanceOf(HistoryChanged)
          }
          expect(transport).toHaveBeenCalledTimes(callsBefore)
        }
        if (expectedUpdateRequired || expectedNoDatabase || expectedBoundary) {
          await expect(gate.fetch('/api/v1/agents/pause', { method: 'PUT' })).rejects.toThrow()
          expect(transport).toHaveBeenCalledTimes(callsBefore)
        }
      }

      const expectedBlock = expectedUpdateRequired
        ? 'update_required'
        : expectedBoundary
          ? 'history_changed'
          : expectedNoDatabase
            ? 'no_database'
            : null
      expect(gate.blocked()).toBe(expectedBlock)
      expect(gate.boundary()).toBe(expectedBoundary)
      expect(gate.history()).toBe(
        expectedObserved === 'unobserved' || expectedObserved === 'none'
          ? undefined
          : expectedObserved,
      )
      expect(gate.epoch()).toBe(expectedEpoch)
    }
  } catch (error) {
    throw new Error(`Seed ${seed} failed after [${log.join(', ')}]: ${String(error)}`, {
      cause: error,
    })
  } finally {
    executedTuples('frontend/write-gate', 'default').add(seed, reached).report()
  }
})

test('a credential command body still arriving when a boundary begins never reaches its caller', async () => {
  let finish: () => void = () => undefined

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"configured":'))
      finish = () => {
        controller.enqueue(new TextEncoder().encode('true}'))
        controller.close()
      }
    },
  })
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(body, { headers: { [HISTORY_HEADER]: HISTORY_A } }))
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)
  const runnerCall = gate.fetch('/api/v1/agents/credentials/holds', { method: 'POST' })
  await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce())
  gate.markBoundary()
  finish()
  await expect(runnerCall).rejects.toBeInstanceOf(HistoryChanged)
})

test('a boundary arriving while a contract client decodes a buffered response throws HistoryChanged instead of returning the receipt', async () => {
  const receipt = { item_id: 'b0000000-0000-4000-8000-00000000000b', seq: '9' }
  const transport = vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify(receipt), {
        headers: {
          'content-type': 'application/json',
          [HISTORY_HEADER]: HISTORY_A,
        },
      }),
  )
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)
  const client = processingClient(location.origin, 'a'.repeat(64), gate.bound())
  const spy = vi.spyOn(Response.prototype, 'text').mockImplementationOnce(async () => {
    gate.observeHistory(HISTORY_B)
    return JSON.stringify(receipt)
  })
  try {
    await expect(
      client.chat(
        '10000000-0000-4000-8000-000000000001',
        '30000000-0000-4000-8000-000000000003',
        { idempotency_key: 'c0000000-0000-4000-8000-00000000000c', text: 'Held message' },
        'c0000000-0000-4000-8000-00000000000c',
      ),
    ).rejects.toBeInstanceOf(HistoryChanged)
    expect(spy).toHaveBeenCalledOnce()
  } finally {
    spy.mockRestore()
  }
})

test('an ordinary Intake GET saying none after a configured history starts a boundary and blocks credential commands', async () => {
  const transport = vi.fn<typeof fetch>(async () => named('none'))
  const gate = createWriteGate(transport)
  gate.observeHistory(HISTORY_A)

  await expect(gate.fetch('/api/v1/header-work')).rejects.toBeInstanceOf(HistoryChanged)
  expect(gate.boundary()).toBe(true)
  expect(gate.blocked()).toBe('history_changed')

  await expect(
    gate.fetch('/api/v1/agents/credentials/holds', { method: 'POST' }),
  ).rejects.toBeInstanceOf(HistoryChanged)
  expect(transport).toHaveBeenCalledOnce()
})

test('a history arriving after an initial no-database start opens a boundary and keeps writes latched after adoption', () => {
  const gate = createWriteGate(vi.fn(async () => named(HISTORY_B)))
  gate.observeNoDatabase()
  expect(gate.blocked()).toBe('no_database')
  expect(gate.boundary()).toBe(false)

  gate.observeHistory(HISTORY_B)
  expect(gate.boundary()).toBe(true)
  expect(gate.blocked()).toBe('history_changed')
  expect(gate.history()).toBeUndefined()

  gate.adoptHistory(HISTORY_B)
  expect(gate.boundary()).toBe(false)
  expect(gate.history()).toBe(HISTORY_B)
  expect(gate.epoch()).toBe(1)
  expect(gate.blocked()).toBe('no_database')
})

test('a post-dispatch transport rejection across a boundary throws HistoryChanged with dispatched true', async () => {
  let fail: (error: unknown) => void = () => undefined

  const gate = createWriteGate(
    vi.fn(
      () =>
        new Promise<Response>((_resolve, reject) => {
          fail = reject
        }),
    ),
  )
  gate.observeHistory(HISTORY_A)

  const sent = gate.fetch('/api/v1/agents/credentials/holds', { method: 'POST' })
  gate.markBoundary()
  fail(new TypeError('network_failed'))
  await expect(sent).rejects.toMatchObject({
    reason: 'history_changed',
    status: null,
    dispatched: true,
  })

  await expect(
    gate.fetch('/api/v1/agents/credentials/holds', { method: 'POST' }),
  ).rejects.toMatchObject({
    reason: 'history_changed',
    status: null,
    dispatched: false,
  })
})

test('after a history is observed, unmarked Intake responses throw UnqualifiedHistory without latching', async () => {
  let calls = 0
  const transport = vi.fn<typeof fetch>(async () => {
    calls += 1
    if (calls === 1) {
      return new Response(JSON.stringify({ code: 'session_not_found' }), { status: 404 })
    }
    if (calls === 2) {
      return new Response('{}', { status: 200 })
    }
    return new Response('Bad Gateway', { status: 502 })
  })
  const onUnqualified = vi.fn()
  const gate = createWriteGate(transport, onUnqualified)
  gate.observeHistory(HISTORY_A)

  await expect(gate.fetch('/api/v1/batches/b/processing/s/history')).rejects.toMatchObject({
    status: 404,
  })
  await expect(gate.fetch('/api/v1/header-work')).rejects.toBeInstanceOf(UnqualifiedHistory)
  await expect(gate.fetch('/api/v1/batches/b/processing/s/history')).rejects.toMatchObject({
    status: 502,
  })
  expect(onUnqualified).toHaveBeenCalledTimes(3)
  expect(gate.blocked()).toBeNull()
  expect(gate.boundary()).toBe(false)

  // Once update_required is latched, an unmarked Intake GET fails closed as WritesBlocked.
  gate.latch('update_required')
  await expect(gate.fetch('/api/v1/batches/b/processing/s/history')).rejects.toEqual(
    new WritesBlocked('update_required'),
  )
})

test('latching update_required invalidates in-flight responses from before the latch', async () => {
  let resolveHeld!: (res: Response) => void
  const held = new Promise<Response>((resolve) => {
    resolveHeld = resolve
  })
  const gate = createWriteGate(vi.fn<typeof fetch>(() => held))
  gate.observeHistory(HISTORY_A)

  const sent = gate.fetch('/api/v1/batches/b/processing/s/inbox', { method: 'POST' })
  gate.latch('update_required')
  resolveHeld(named(HISTORY_A, { status: 200 }))

  await expect(sent).rejects.toMatchObject({
    reason: 'history_changed',
    status: 200,
    dispatched: true,
  })
})

test.each([
  ['another origin', 'http://elsewhere.test/api/v1/bootstrap'],
  ['a path outside the API', '/personal-runner/claude'],
  ['a path that only starts like the API', '/api/v10/bootstrap'],
  ['credentials in the URL', `${location.protocol}//user:secret@${location.host}/api/v1/bootstrap`],
])('the gate refuses %s before sending', async (_case, target) => {
  const transport = vi.fn<typeof fetch>()
  const gate = createWriteGate(transport)
  await expect(gate.fetch(target)).rejects.toBeInstanceOf(ForeignTarget)
  if (!target.includes('@')) {
    await expect(gate.fetch(new Request(new URL(target, location.origin)))).rejects.toBeInstanceOf(
      ForeignTarget,
    )
  }
  await expect(gate.bound()(target, { method: 'POST' })).rejects.toBeInstanceOf(ForeignTarget)
  expect(transport).not.toHaveBeenCalled()
})

test('the intake sender refuses a foreign target before calling fetch, and never follows a redirect', async () => {
  const send = vi.fn<typeof fetch>(async () => new Response('{}'))
  vi.stubGlobal('fetch', send)
  try {
    await expect(sendToIntake('http://elsewhere.test/api/v1/health')).rejects.toBeInstanceOf(
      ForeignTarget,
    )
    await expect(
      sendToIntake(new Request('http://elsewhere.test/api/v1/health')),
    ).rejects.toBeInstanceOf(ForeignTarget)
    expect(send).not.toHaveBeenCalled()

    await sendToIntake('/api/v1/health', { redirect: 'follow' })
    expect(send).toHaveBeenCalledWith(`${location.origin}/api/v1/health`, { redirect: 'error' })
    await sendToIntake(new Request(`${location.origin}/api/v1/health`))
    expect((send.mock.calls[1][0] as Request).redirect).toBe('error')
  } finally {
    vi.unstubAllGlobals()
  }
})

test('without access a write is refused, and a read waits for it to return', async () => {
  const transport = vi.fn(async () => new Response('{"read":true}'))
  const gate = createWriteGate(transport)
  const heard = vi.fn()
  gate.subscribe(heard)
  gate.setAccess(false)
  gate.setAccess(false)
  expect(heard).toHaveBeenCalledOnce()
  expect(gate.blocked()).toBe('no_access')
  await expect(gate.fetch('/api/v1/batches', { method: 'POST' })).rejects.toEqual(
    new WritesBlocked('no_access'),
  )
  expect(classifyFailure(new WritesBlocked('no_access'))).toEqual({
    kind: 'rejected',
    code: 'no_access',
  })

  const read = gate.fetch('/api/v1/header-work')
  await new Promise((resolve) => setTimeout(resolve))
  expect(transport).not.toHaveBeenCalled()
  gate.setAccess(true)
  expect(gate.blocked()).toBeNull()
  expect(await (await read).json()).toEqual({ read: true })
  expect(transport).toHaveBeenCalledOnce()
})

test('a waiting read ends with its caller or its workspace, but outlives its own deadline', async () => {
  const signals: (AbortSignal | null | undefined)[] = []
  const gate = createWriteGate(async (_input, init) => {
    signals.push(init?.signal)
    return new Response('{}')
  })
  gate.setAccess(false)
  const caller = new AbortController()
  const cancelled = gate.fetch('/api/v1/header-work', { signal: caller.signal })
  const left = gate.bound()('/api/v1/header-work')
  const overdue = gate.fetch('/api/v1/header-work', {
    signal: AbortSignal.abort(new DOMException('late', 'TimeoutError')),
  })
  caller.abort(new Error('unmounted'))
  await expect(cancelled).rejects.toThrow('unmounted')
  gate.startAgain()
  await expect(left).rejects.toBeInstanceOf(HistoryChanged)
  gate.setAccess(true)
  await overdue
  expect(signals.map((signal) => signal?.aborted)).toEqual([false])
})

test('a read refused for access is sent again only after access was lost and returned', async () => {
  let status = 401
  const transport = vi.fn(async () => new Response('{}', { status }))
  let lost = false
  const gate = createWriteGate(transport, undefined, async () => gate.setAccess(!lost))
  // Bootstrap still allows access, so the refusal stands.
  expect((await gate.fetch('/api/v1/header-work')).status).toBe(401)
  expect(transport).toHaveBeenCalledOnce()

  lost = true
  const read = gate.fetch('/api/v1/header-work')
  await vi.waitFor(() => expect(gate.blocked()).toBe('no_access'))
  expect(transport).toHaveBeenCalledTimes(2)
  status = 200
  gate.setAccess(true)
  expect((await read).status).toBe(200)
  expect(transport).toHaveBeenCalledTimes(3)
})

test('losing access is said after an update or a restore, and before a missing database', () => {
  const gate = createWriteGate()
  gate.latch('no_database')
  gate.setAccess(false)
  expect(gate.blocked()).toBe('no_access')
  gate.markBoundary()
  expect(gate.blocked()).toBe('history_changed')
  gate.latch('update_required')
  expect(gate.blocked()).toBe('update_required')
})

test('a needed update is what blocks the page, before or after a boundary or lost access', () => {
  const losses = [
    () => {},
    (gate: WriteGate) => gate.markBoundary(),
    (gate: WriteGate) => gate.setAccess(false),
    (gate: WriteGate) => gate.latch('no_database'),
  ]
  for (const lose of losses) {
    const before = createWriteGate()
    before.latch('update_required')
    lose(before)
    expect(before.blocked()).toBe('update_required')

    const after = createWriteGate()
    lose(after)
    after.latch('update_required')
    expect(after.blocked()).toBe('update_required')
  }
})

test('the update rule is the same asked of the gate or of what blocks it', () => {
  const others: (WriteBlock | null)[] = [null, 'no_database', 'history_changed', 'no_access']
  expect(others.some(requiresUpdate)).toBe(false)
  expect(requiresUpdate('update_required')).toBe(true)

  const gate = createWriteGate()
  const steps = [
    () => {},
    () => gate.latch('no_database'),
    () => gate.setAccess(false),
    () => gate.markBoundary(),
    () => gate.latch('update_required'),
    () => gate.setAccess(true),
    () => gate.adoptHistory(HISTORY_B),
  ]
  const answers = steps.map((step) => {
    step()
    expect(gate.updateRequired()).toBe(requiresUpdate(gate.blocked()))
    return gate.updateRequired()
  })
  expect(answers).toEqual([false, false, false, false, true, true, true])
})

test('an answer to a request sent before access was lost is still used', async () => {
  let answer!: (response: Response) => void
  const gate = createWriteGate(() => new Promise((resolve) => (answer = resolve)))
  const save = gate.fetch('/api/v1/batches', { method: 'POST' })
  gate.setAccess(false)
  answer(new Response('{"saved":true}'))
  expect(await (await save).json()).toEqual({ saved: true })
})

test('what a dropped workspace left behind can never send, even once access returns', async () => {
  const transport = vi.fn(async () => new Response('{}'))
  const gate = createWriteGate(transport)
  const left = gate.bound()
  gate.setAccess(false)
  gate.startAgain()
  gate.setAccess(true)
  await expect(left('/api/v1/batches', { method: 'POST' })).rejects.toBeInstanceOf(HistoryChanged)
  await gate.bound()('/api/v1/batches', { method: 'POST' })
  expect(transport).toHaveBeenCalledOnce()
})

test('only a refusal for access asks what access there is', async () => {
  const refused = vi.fn(async () => undefined)
  let status = 401
  const gate = createWriteGate(async () => new Response('{}', { status }), undefined, refused)
  await gate.fetch('/api/v1/header-work')
  status = 403
  await gate.fetch('/api/v1/header-work')
  expect(refused).toHaveBeenCalledTimes(2)
  for (status of [200, 404, 409, 503]) {
    await gate.fetch('/api/v1/header-work')
  }
  expect(refused).toHaveBeenCalledTimes(2)
})

test('a watch on access fails if it was missing at the start or lost at any time since', () => {
  const gate = createWriteGate()
  const kept = gate.watchAccess()
  expect(kept()).toBe(true)
  gate.setAccess(false)
  const without = gate.watchAccess()
  gate.setAccess(true)
  expect(kept()).toBe(false)
  expect(without()).toBe(false)
  expect(gate.watchAccess()()).toBe(true)
})
