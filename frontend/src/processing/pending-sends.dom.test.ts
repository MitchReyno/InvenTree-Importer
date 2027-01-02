import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { chat, H, history, status } from '#/test/session-history'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey, type ServerScope } from '#/queries/scope'
import {
  chatDraftKey,
  clearPendingSends,
  dropScopeSends,
  hasAnyPendingSend,
  lotDraftPrefix,
  nextHistoryOrder,
  pendingSendKey,
  retireCoveredSends,
  settlePendingSend,
  siblingSendKey,
  startPendingSend,
  unreadPendingSends,
  unsettledSends,
  usePendingSends,
  type PendingSend,
} from './pending-sends'

const send = (key: string, text: string, extra: Partial<PendingSend> = {}): PendingSend => ({
  key,
  text,
  jobId: H.job,
  after: 2,
  status: 'sending',
  ...extra,
})

const scope: ServerScope = {
  origin: 'http://127.0.0.1:4310',
  actorId: 'actor',
  targetId: 'target',
  targetContextId: 'context',
}
const session = {
  storeKey: pendingSendKey(scope, 'batch', H.attempt),
  batchId: 'batch',
  attemptId: H.attempt,
}

const historyKey = (which: 'newest' | 'page') =>
  serverQueryKey(scope, 'processing', 'batch', 'history', H.job, which)

function heldSends() {
  return renderHook(() => usePendingSends(session.storeKey)).result.current
}

afterEach(() => dropScopeSends(scope))

describe('unreadPendingSends', () => {
  it('matches each newer chat row to one send, so a second identical send stays shown', () => {
    const read = history([chat(3, 3, 'Again?'), chat(2, 2, 'Earlier'), status(1, 1, 'x')])
    const shown = unreadPendingSends([send('a', 'Again?'), send('b', 'Again?')], read)
    expect(shown.map((item) => item.key)).toEqual(['b'])
  })

  it('shows a saved send only while the read is older than its row', () => {
    const saved = send('a', 'Hello', { status: 'saved', seq: 3, savedOrder: 10 })
    const older = history([chat(2, 2, 'Earlier')])
    // A surface whose read predates the row, such as a stale session page, still shows it.
    expect(unreadPendingSends([saved], { ...older, readOrder: 9 })).toEqual([saved])
    const holding = history([chat(3, 3, 'Hello'), chat(2, 2, 'Earlier')])
    expect(unreadPendingSends([saved], holding)).toEqual([])
    // Once the newest page has rolled past the row, it never returns.
    const rolled = history([chat(9, 9, 'Later'), status(1, 1, 'x')])
    expect(unreadPendingSends([saved], rolled)).toEqual([])
  })

  it('treats a read started after the receipt as covering a row pushed off by agent actions', () => {
    const saved = send('a', 'Hello', { status: 'saved', seq: 3, savedOrder: 10 })
    const actionsOnly = history([status(250, 30, 'Working'), status(249, 29, 'Working')])
    expect(unreadPendingSends([saved], { ...actionsOnly, readOrder: 9 })).toEqual([saved])
    expect(unreadPendingSends([saved], { ...actionsOnly, readOrder: 11 })).toEqual([])
  })

  it('matches a send only to rows of the lot it went through, whichever lot the read is through', () => {
    const first = send('a', 'Again?')
    const otherRow = { id: `inbox:${H.otherJob}:3` }
    // Each lot numbers its own rows, so the other lot's third row isn't this send's.
    expect(
      unreadPendingSends([first], history([chat(3, 3, 'Again?', otherRow)])).map(
        (item) => item.key,
      ),
    ).toEqual(['a'])

    const second = send('b', 'Again?', { jobId: H.otherJob })
    const read = history([chat(3, 4, 'Again?', otherRow), chat(3, 3, 'Again?')])
    expect(unreadPendingSends([first, second], read)).toEqual([])
    const saved = { ...second, status: 'saved' as const, seq: 4, savedOrder: 10 }
    const older = history([chat(9, 9, 'Later'), chat(3, 4, 'Again?', otherRow)])
    expect(unreadPendingSends([saved], { ...older, readOrder: 9 })).toEqual([saved])
  })

  it('leaves an unconfirmed send to the message box', () => {
    const read = history([])
    expect(unreadPendingSends([send('a', 'Hi', { status: 'unconfirmed' })], read)).toEqual([])
  })
})

describe('the send store', () => {
  it('keeps every saved send while a held read stays stale, and retires each once all reads cover it', () => {
    const client = createServerQueryClient()
    client.setQueryData(historyKey('newest'), { ...history([]), readOrder: nextHistoryOrder() })
    for (let index = 1; index <= 25; index += 1) {
      const item = send(`k${index}`, `Message ${index}`)
      startPendingSend(session, item)
      settlePendingSend(session.storeKey, {
        ...item,
        status: 'saved',
        seq: index,
        savedOrder: nextHistoryOrder(),
      })
    }
    retireCoveredSends(client, scope)
    expect(heldSends()).toHaveLength(25)

    // The drawer reads again; the session page's older copy is still held, so nothing goes yet.
    client.setQueryData(historyKey('page'), { ...history([]), readOrder: 0 })
    client.setQueryData(historyKey('newest'), { ...history([]), readOrder: nextHistoryOrder() })
    retireCoveredSends(client, scope)
    expect(heldSends()).toHaveLength(25)

    client.setQueryData(historyKey('page'), { ...history([]), readOrder: nextHistoryOrder() })
    retireCoveredSends(client, scope)
    expect(heldSends()).toHaveLength(0)
  })

  it('retires a session’s send only against reads of that session or of all of them', () => {
    const client = createServerQueryClient()

    const key = (which: 'newest' | 'page', shown: string) =>
      serverQueryKey(scope, 'processing', 'batch', 'history', H.job, which, shown)

    const item = send('k', 'Hello')
    startPendingSend(session, item)
    settlePendingSend(session.storeKey, {
      ...item,
      status: 'saved',
      seq: 3,
      savedOrder: nextHistoryOrder(),
    })
    // A stale read of another session doesn't hold it; a stale read of its own does.
    client.setQueryData(key('newest', 'other'), { ...history([]), readOrder: 0 })
    client.setQueryData(key('newest', H.attempt), { ...history([]), readOrder: 0 })
    client.setQueryData(key('page', 'all'), { ...history([]), readOrder: nextHistoryOrder() })
    retireCoveredSends(client, scope)
    expect(heldSends()).toHaveLength(1)

    client.setQueryData(key('page', 'all'), { ...history([]), readOrder: 0 })
    client.setQueryData(key('newest', H.attempt), { ...history([]), readOrder: nextHistoryOrder() })
    retireCoveredSends(client, scope)
    expect(heldSends()).toHaveLength(1)

    client.setQueryData(key('page', 'all'), { ...history([]), readOrder: nextHistoryOrder() })
    retireCoveredSends(client, scope)
    expect(heldSends()).toHaveLength(0)
  })

  it('keeps a saved send until reads of its session through every lot cover it', () => {
    const client = createServerQueryClient()

    const key = (jobId: string) =>
      serverQueryKey(scope, 'processing', 'batch', 'history', jobId, 'page', H.attempt)

    const item = send('k', 'Hello')
    startPendingSend(session, item)
    const stale = { ...history([]), readOrder: 0 }
    client.setQueryData(key(H.job), stale)
    client.setQueryData(key(H.otherJob), stale)
    settlePendingSend(session.storeKey, {
      ...item,
      status: 'saved',
      seq: 3,
      savedOrder: nextHistoryOrder(),
    })
    client.setQueryData(key(H.job), { ...history([]), readOrder: nextHistoryOrder() })
    retireCoveredSends(client, scope)
    expect(heldSends()).toHaveLength(1)

    client.setQueryData(key(H.otherJob), { ...history([]), readOrder: nextHistoryOrder() })
    retireCoveredSends(client, scope)
    expect(heldSends()).toHaveLength(0)
  })

  it('ignores a send that settles after its scope ended', () => {
    const item = send('late', 'Hello')
    startPendingSend(session, item)
    dropScopeSends(scope)
    settlePendingSend(session.storeKey, { ...item, status: 'unconfirmed' })
    settlePendingSend(session.storeKey, { ...item, status: 'saved', seq: 4, savedOrder: 1 })
    expect(heldSends()).toHaveLength(0)
  })

  it('keeps a saved send while a history read is in flight, even one with no data yet', async () => {
    const client = createServerQueryClient()
    client.setQueryData(historyKey('newest'), { ...history([]), readOrder: 0 })

    let land: (read: unknown) => void = () => {}

    const pageRead = client.fetchQuery({
      queryKey: historyKey('page'),
      queryFn: () =>
        new Promise((settle) => {
          land = settle
        }),
    })
    const item = send('k', 'Hello')
    startPendingSend(session, item)
    settlePendingSend(session.storeKey, {
      ...item,
      status: 'saved',
      seq: 3,
      savedOrder: nextHistoryOrder(),
    })
    client.setQueryData(historyKey('newest'), {
      ...history([chat(3, 3, 'Hello')]),
      readOrder: nextHistoryOrder(),
    })
    retireCoveredSends(client, scope)
    expect(heldSends()).toHaveLength(1)

    // The page's read started before the send and lands without the row: it still shows it.
    land({ ...history([chat(2, 2, 'Earlier')]), readOrder: 0 })
    await pageRead
    retireCoveredSends(client, scope)
    expect(heldSends()).toHaveLength(1)
  })

  it('starts a new send above the rows earlier sends were saved as, after they retire', () => {
    const client = createServerQueryClient()
    const first = send('first', 'Again?')
    startPendingSend(session, first)
    settlePendingSend(session.storeKey, {
      ...first,
      status: 'saved',
      seq: 9,
      savedOrder: nextHistoryOrder(),
    })
    const read = {
      ...history([chat(9, 9, 'Again?'), chat(2, 2, 'Earlier')]),
      readOrder: nextHistoryOrder(),
    }
    client.setQueryData(historyKey('newest'), read)
    retireCoveredSends(client, scope)
    expect(heldSends()).toHaveLength(0)

    // The second identical message is still sending; the first one's row is not its own.
    startPendingSend(session, send('second', 'Again?'))
    expect(unreadPendingSends(heldSends(), read).map((item) => item.key)).toEqual(['second'])
  })

  it('keeps a send’s floor through an unconfirmed attempt, so its retry still shows as sending', () => {
    const first = send('first', 'Again?')
    startPendingSend(session, first)
    settlePendingSend(session.storeKey, {
      ...first,
      status: 'saved',
      seq: 9,
      savedOrder: nextHistoryOrder(),
    })
    const second = send('second', 'Again?')
    startPendingSend(session, second)
    settlePendingSend(session.storeKey, { ...second, status: 'unconfirmed' })
    // The history now holds the first message's row, so the first send retires.
    const client = createServerQueryClient()
    const read = {
      ...history([chat(9, 9, 'Again?'), chat(2, 2, 'Earlier')]),
      readOrder: nextHistoryOrder(),
    }
    client.setQueryData(historyKey('newest'), read)
    retireCoveredSends(client, scope)
    expect(heldSends().map((item) => item.key)).toEqual(['second'])

    // The retry passes the record the message box holds, as Retry this message does.
    const held = heldSends().find((item) => item.key === 'second')!
    startPendingSend(session, { ...held, status: 'sending' })
    expect(unreadPendingSends(heldSends(), read).map((item) => item.key)).toEqual(['second'])
  })

  it('tracks whether any send is in flight or unconfirmed and clears all sends on demand', () => {
    expect(hasAnyPendingSend()).toBe(false)
    const item = send('k-flight', 'Wait')
    startPendingSend(session, item)
    expect(hasAnyPendingSend()).toBe(true)

    settlePendingSend(session.storeKey, { ...item, status: 'unconfirmed' })
    expect(hasAnyPendingSend()).toBe(true)

    settlePendingSend(session.storeKey, {
      ...item,
      status: 'saved',
      seq: 3,
      savedOrder: nextHistoryOrder(),
    })
    expect(hasAnyPendingSend()).toBe(false)

    startPendingSend(session, send('k-flight-2', 'Again'))
    expect(hasAnyPendingSend()).toBe(true)
    clearPendingSends()
    expect(hasAnyPendingSend()).toBe(false)
    expect(heldSends()).toHaveLength(0)
  })
})

describe('what a lot’s message box answers for', () => {
  const later = {
    storeKey: pendingSendKey(scope, 'batch', H.attempt2),
    batchId: 'batch',
    attemptId: H.attempt2,
  }

  const held = (view: { storeKey: string }, jobId: string = H.job) =>
    unsettledSends(view.storeKey, jobId).map(({ key, session: to }) => [key, to.attemptId])

  it('is the lot’s own to any session, and the shown session’s through any lot', () => {
    startPendingSend(session, send('own', 'To the first session'))
    startPendingSend(session, send('peer', 'Through another lot', { jobId: H.otherJob }))
    startPendingSend(later, send('saved', 'Arrived'))
    settlePendingSend(later.storeKey, send('saved', 'Arrived', { status: 'saved', seq: 4 }))

    expect(held(later)).toEqual([['own', H.attempt]])
    expect(held(session)).toEqual([
      ['own', H.attempt],
      ['peer', H.attempt],
    ])
    expect(held(later, H.otherJob)).toEqual([['peer', H.attempt]])
    // The list is the same one until a send changes, as React's store needs.
    expect(unsettledSends(later.storeKey, H.job)).toBe(unsettledSends(later.storeKey, H.job))
  })

  it('is a draft for each session, all under the lot', () => {
    const draft = chatDraftKey(session.storeKey, H.job)
    expect(draft).not.toBe(chatDraftKey(later.storeKey, H.job))
    expect(siblingSendKey(session.storeKey, H.attempt2)).toBe(later.storeKey)
    const lot = lotDraftPrefix(later.storeKey, H.job)
    expect(draft.startsWith(lot)).toBe(true)
    expect(chatDraftKey(session.storeKey, H.otherJob).startsWith(lot)).toBe(false)
  })
})

it('keeps when a send started however it ends', () => {
  vi.useFakeTimers({ now: new Date(2026, 10, 6, 23, 59), toFake: ['Date'] })
  const sent = new Date().toISOString()
  startPendingSend(session, send('a', 'Hi'))
  vi.setSystemTime(new Date(2026, 10, 7, 0, 1))
  settlePendingSend(session.storeKey, send('a', 'Hi', { status: 'saved', seq: 3 }))
  vi.useRealTimers()

  expect(heldSends()[0]).toMatchObject({ status: 'saved', sentAt: sent })
})
