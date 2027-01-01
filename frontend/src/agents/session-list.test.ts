import { expect, test } from 'vitest'
import { S, sessionList, sessionRow } from '#/test/agent-sessions'
import { mergedRows, rowsFromStalePages } from './session-list'

const rows = (pages: Parameters<typeof mergedRows>[0]) =>
  mergedRows(pages).map((row) => [row.job_id, row.attempt_id])

test('a job whose newer session moved it to an earlier page keeps its first place', () => {
  const first = sessionList({
    sessions: [sessionRow({ job_id: S.job(1), attempt_id: S.attempt(2) })],
  })
  const second = sessionList({
    sessions: [
      sessionRow({ job_id: S.job(1), attempt_id: S.attempt(1) }),
      sessionRow({ job_id: S.job(2), attempt_id: S.attempt(3) }),
    ],
  })

  expect(rows([first, second])).toEqual([
    [S.job(1), S.attempt(2)],
    [S.job(2), S.attempt(3)],
  ])
})

test('a group listed under another of its lots between page reads is shown once', () => {
  const first = sessionList({
    sessions: [sessionRow({ job_id: S.job(1), attempt_id: S.attempt(1) })],
  })
  const second = sessionList({
    sessions: [
      sessionRow({ job_id: S.job(2), attempt_id: S.attempt(1) }),
      sessionRow({ job_id: S.job(3), attempt_id: S.attempt(3) }),
    ],
  })

  expect(rows([first, second])).toEqual([
    [S.job(1), S.attempt(1)],
    [S.job(3), S.attempt(3)],
  ])
})

test('a row counts as stale only when the page that supplied it is', () => {
  const first = sessionList({
    sessions: [sessionRow({ job_id: S.job(1), attempt_id: S.attempt(2) })],
  })
  const second = sessionList({
    sessions: [
      sessionRow({ job_id: S.job(1), attempt_id: S.attempt(1) }),
      sessionRow({ job_id: S.job(2), attempt_id: S.attempt(3) }),
    ],
  })

  expect([...rowsFromStalePages([first, second], [true, false])]).toEqual([S.job(2)])
  expect([...rowsFromStalePages([first, second], [false, true])]).toEqual([S.job(1)])
})
