import { expect, test } from 'vitest'
import type { SessionLotStatus } from '#/processing/source'
import { render } from '#/test/render'
import { LotStatusPill } from './LotStatusPill'

const words = (status: SessionLotStatus, paused = false) =>
  render(<LotStatusPill status={status} paused={paused} />).container.textContent

const READS: [SessionLotStatus, RegExp][] = [
  [{ kind: 'job', state: 'running' }, /Working$/],
  [{ kind: 'job', state: 'unclaimed' }, /Waiting for a session$/],
  // An interrupted attempt whose session can't resume has failed.
  [{ kind: 'job', state: 'interrupted', sessionState: 'interrupted' }, /Interrupted$/],
  [{ kind: 'job', state: 'interrupted', sessionState: 'resume_unavailable' }, /Failed$/],
  [{ kind: 'held' }, /Waiting on Match$/],
  [{ kind: 'left', how: 'released' }, /Left this session$/],
  [{ kind: 'left', how: 'finished' }, /Done$/],
  [{ kind: 'left', how: 'cancelled' }, /Cancelled$/],
  [{ kind: 'left', how: 'failed' }, /Failed$/],
]

test.each(READS)('%j reads as %s', (status, expected) => {
  expect(words(status)).toMatch(expected)
})

test('a queued lot reads as paused while the batch is', () => {
  expect(words({ kind: 'job', state: 'queued' })).toMatch(/Queued$/)
  expect(words({ kind: 'job', state: 'queued' }, true)).toMatch(/Paused$/)
})
